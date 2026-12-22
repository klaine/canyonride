import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonBiomeId, CanyonTheme } from './CanyonTheme';
import type { CanyonPath } from './CanyonPath';
import type { CanyonWorldGeometry } from './CanyonGenerator';
import { computeStrataDipOffset } from './StrataProfile';
import { bedThicknessAt, createBedTable } from './StrataBeds';
import { findTalusContacts } from './TalusAprons';
import { buildFallenShape, FALLEN_SHAPE_KINDS, type FallenShapeKind } from './FallenBlockShapes';
import {
  applyCanyonAerialHaze,
  CanyonShaderUniforms,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';
import {
  computeGeoLocalBounds,
  GeoLocalBounds,
  TrackClearanceIndex,
} from './TrackClearance';

export interface BiomeFormationsRig {
  group: THREE.Group;
  updateVisibility: (playerS: number, playerPos?: THREE.Vector3) => void;
  dispose: () => void;
}

type FormationArchetype =
  | 'cliff_buttress'
  | 'basalt_columns'
  | 'bryce_hoodoo'
  | 'hoodoo_spire'
  | 'hoodoo_spire_b'
  | 'navajo_fin'
  | 'badland_mound'
  | 'marble_rib'
  | 'alpine_crag'
  | 'glacial_slab'
  | 'himalaya_serac'
  | 'himalaya_thrust_slab';

interface FormationEntry {
  matrix: THREE.Matrix4;
  shadowDeficit: number;
  skyDeficit: number;
  waterY: number;
  groundY: number;
}

interface FormationChunk {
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

function fHash3(ix: number, iy: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix, 374761393) +
      Math.imul(iy, 668265263) +
      Math.imul(iz, 2147483647) +
      Math.imul(seed, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const n000 = fHash3(ix, iy, iz, seed);
  const n100 = fHash3(ix + 1, iy, iz, seed);
  const n010 = fHash3(ix, iy + 1, iz, seed);
  const n110 = fHash3(ix + 1, iy + 1, iz, seed);
  const n001 = fHash3(ix, iy, iz + 1, seed);
  const n101 = fHash3(ix + 1, iy, iz + 1, seed);
  const n011 = fHash3(ix, iy + 1, iz + 1, seed);
  const n111 = fHash3(ix + 1, iy + 1, iz + 1, seed);
  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  return nx00 + (nx10 - nx00) * uy + (nx01 + (nx11 - nx01) * uy - (nx00 + (nx10 - nx00) * uy)) * uz;
}

function fFbm3(x: number, y: number, z: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * fNoise3(x * freq, y * freq, z * freq, seed + i * 31);
    norm += amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / norm;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Strips UV attributes and ensures every part has matching position, normal, aVertexAO attributes
 * before merging into a single indexed BufferGeometry.
 */
function finalizeMergedFormation(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const cleaned = parts.map((g) => {
    const out = g.index ? g.toNonIndexed() : g.clone();
    if (out.attributes.uv) out.deleteAttribute('uv');
    if (!out.attributes.normal) out.computeVertexNormals();
    if (!out.attributes.aVertexAO) {
      const cnt = out.attributes.position.count;
      out.setAttribute('aVertexAO', new THREE.BufferAttribute(new Float32Array(cnt).fill(0.9), 1));
    }
    return out;
  });
  const merged = mergeGeometries(cleaned, false)!;
  cleaned.forEach((g) => g.dispose());
  parts.forEach((g) => g.dispose());
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Tall stepped stratified sandstone cliff buttress / pilaster rib (breaks smooth heightfield cliff silhouettes).
 * Includes a deep flared underground root skirt (y = -0.35..0) so steep cliff walls NEVER expose a flat bottom cap!
 */
function buildCliffButtressGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 18 : 10;
  const hSegs = highDetail ? 18 : 9;
  const geo = new THREE.CylinderGeometry(0.54, 1.18, 1.35, radSegs, hSegs, false);
  geo.translate(0, 0.325, 0); // spans y = -0.35 .. +1.0
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);
  const rng = new SeededRandom(`buttress-${seed}`);
  const planes = Array.from({ length: 5 }, (_, i) => {
    const a = (i / 5) * Math.PI * 2 + rng.range(-0.32, 0.32);
    return { nx: Math.cos(a), nz: Math.sin(a), cut: rng.range(0.68, 0.92) };
  });

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);

    if (r > 0.01) {
      const ang = Math.atan2(z, x);
      const warp = (fFbm3(x * 2.2, y * 3.1, z * 2.2, seed, 3) - 0.5) * 0.26;
      const bedPhase = (h * 4.2 + warp * 0.65 + 4) % 1;
      const shelf = bedPhase < 0.18 ? 0.86 + bedPhase * 0.78 : 1.0 - (bedPhase - 0.18) * 0.12;
      const flute = 0.90 + 0.20 * Math.sin(ang * 3.0 + seed * 1.3 + warp * 4.0);
      // Flare talus pedestal organically below y = 0 so it anchors cleanly into steep rock slopes
      const rootFlare = y < 0 ? 1.0 + Math.abs(y) * 0.45 : 1.0;
      const stepRetreat = 1.0 - Math.pow(h, 1.35) * 0.30;
      const scale = shelf * flute * stepRetreat * rootFlare * (1.0 + warp * 0.42);
      x *= scale * 1.24;
      z *= scale * 0.94;

      for (const p of planes) {
        const d = x * p.nx + z * p.nz;
        const limit = p.cut * (1.0 - h * 0.26) * shelf * rootFlare;
        if (d > limit) {
          const push = (d - limit) * 0.80;
          x -= p.nx * push;
          z -= p.nz * push;
        }
      }

      const undercutAO = bedPhase < 0.22 ? 0.62 + (bedPhase / 0.22) * 0.38 : 1.0;
      const baseAO = clamp(0.56 + h * 0.44, 0.52, 1.0);
      ao[i] = clamp(undercutAO * baseAO * (0.86 + warp * 0.4), 0.36, 1.0);
    } else {
      y += (fNoise3(x * 3, y * 3, z * 3, seed + 9) - 0.5) * 0.04;
      ao[i] = h > 0.5 ? 0.98 : 0.48;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Multi-prism hexagonal volcanic basalt column cluster for Black Gorge.
 * Tightly packed 6-sided sheared prisms at staggered heights with deep vertical joint AO.
 */
function buildBasaltColumnsGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const rng = new SeededRandom(`basalt-cols-${seed}`);
  const parts: THREE.BufferGeometry[] = [];
  const colSpecs: [number, number, number, number][] = highDetail
    ? [
        [0.0, 0.0, 0.34, 1.0],
        [0.52, 0.06, 0.30, 0.84],
        [-0.48, 0.14, 0.31, 0.78],
        [0.24, 0.48, 0.28, 0.68],
        [-0.26, -0.46, 0.29, 0.90],
        [0.28, -0.44, 0.27, 0.60],
        [-0.56, -0.32, 0.26, 0.52],
        [0.64, -0.32, 0.24, 0.44],
      ]
    : [
        [0.0, 0.0, 0.36, 1.0],
        [0.52, 0.06, 0.32, 0.84],
        [-0.48, 0.14, 0.33, 0.76],
        [-0.24, -0.46, 0.30, 0.88],
        [0.26, 0.46, 0.28, 0.66],
      ];

  for (let c = 0; c < colSpecs.length; c++) {
    const [cx, cz, rad, hScale] = colSpecs[c];
    const h = hScale * rng.range(0.90, 1.08);
    // Extend prisms 0.35 units below y=0 so stepped slopes never expose a hovering bottom edge
    const colGeo = new THREE.CylinderGeometry(rad * 0.96, rad * 1.08, h + 0.35, 6, highDetail ? 6 : 2, false);
    colGeo.translate(0, (h - 0.35) * 0.5, 0);
    const pos = colGeo.attributes.position as THREE.BufferAttribute;
    const ao = new Float32Array(pos.count);
    const tiltX = rng.range(-0.07, 0.07);
    const tiltZ = rng.range(-0.07, 0.07);
    const yaw = (c % 2) * (Math.PI / 6) + rng.range(-0.08, 0.08);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const hn = clamp(y / Math.max(0.01, h), 0, 1);

      // Subtle fracture chip along prism joints + canted basalt fracture cap
      const chip = (fNoise3((x + cx) * 5.2, y * 4.8, (z + cz) * 5.2, seed + c * 19) - 0.5) * 0.06;
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      x = rx * (1.0 + chip) + cx + hn * tiltX * 0.35;
      z = rz * (1.0 + chip) + cz + hn * tiltZ * 0.35;
      if (hn > 0.95) {
        y += rx * tiltX * 0.55 + rz * tiltZ * 0.55;
      }
      pos.setXYZ(i, x, y, z);

      // Darken seams between adjacent basalt prisms + base contact
      const distFromCluster = Math.hypot(x, z);
      const innerJointAO = clamp(0.45 + distFromCluster * 0.85, 0.42, 1.0);
      ao[i] = clamp(innerJointAO * (0.58 + hn * 0.42), 0.34, 1.0);
    }
    colGeo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
    colGeo.computeVertexNormals();
    parts.push(colGeo);
  }
  return finalizeMergedFormation(parts);
}

/**
 * Iconic multi-tiered Bryce Canyon Claron limestone hoodoo spire cluster:
 * pinched eroded necks, bulging sandstone collars, overhanging wide caprock hats & vertical rain fluting.
 */
function buildBryceHoodooGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const rng = new SeededRandom(`bryce-hoodoo-${seed}`);
  const parts: THREE.BufferGeometry[] = [];
  const spires: [number, number, number, number][] = highDetail
    ? [
        [0.0, 0.0, 0.38, 1.0],
        [0.54, 0.16, 0.28, 0.74],
        [-0.48, -0.18, 0.26, 0.62],
        [0.14, -0.48, 0.22, 0.48],
      ]
    : [
        [0.0, 0.0, 0.40, 1.0],
        [0.52, 0.14, 0.29, 0.72],
        [-0.46, -0.16, 0.26, 0.58],
      ];

  const radSegs = highDetail ? 16 : 9;
  const hSegs = highDetail ? 20 : 10;

  for (let s = 0; s < spires.length; s++) {
    const [sx, sz, baseR, hScale] = spires[s];
    const h = hScale * rng.range(0.92, 1.08);
    const geo = new THREE.CylinderGeometry(baseR, baseR, h + 0.35, radSegs, hSegs, false);
    geo.translate(0, (h - 0.35) * 0.5, 0);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const ao = new Float32Array(pos.count);
    const phase = rng.range(0, Math.PI * 2);

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const hn = clamp(y / Math.max(0.01, h), 0, 1);
      const r = Math.hypot(x, z);

      // Characteristic hoodoo silhouette: broad pedestal -> pinched soft necks -> bulbous collars -> caprock hat!
      const pedestal = 1.45 * Math.pow(1.0 - hn, 1.8);
      const neckPinch =
        0.58 +
        0.22 * Math.sin(hn * Math.PI * 5.2 + phase) +
        0.14 * Math.cos(hn * Math.PI * 9.5 + phase * 0.7);
      const capHat = hn > 0.80 && hn < 0.96 ? 1.0 + Math.sin(((hn - 0.80) / 0.16) * Math.PI) * 0.42 : 1.0;
      const crownTaper = hn > 0.95 ? 1.0 - ((hn - 0.95) / 0.05) * 0.45 : 1.0;
      const profile = Math.max(0.24, (pedestal * 0.55 + neckPinch * 0.75) * capHat * crownTaper);

      if (r > 0.005) {
        const ang = Math.atan2(z, x);
        // Vertical rain-fluting ribs etched down limestone flanks
        const flute = 1.0 + 0.12 * Math.sin(ang * 7.0 + phase) + 0.06 * Math.cos(ang * 13.0 - hn * 2.0);
        const crag = 1.0 + (fFbm3(x * 4.0 + sx, hn * 6.0, z * 4.0 + sz, seed + s * 37, 2) - 0.5) * 0.18;
        const sc = profile * flute * crag;
        x = x * sc + sx + Math.sin(hn * 3.1 + phase) * 0.04;
        z = z * sc + sz + Math.cos(hn * 2.7 + phase) * 0.04;
        // Dark crevice AO tucked inside pinched hoodoo necks and underside of caprock hat
        const neckAO = clamp(0.52 + (profile - 0.35) * 0.65, 0.42, 1.0);
        ao[i] = clamp(neckAO * (0.60 + hn * 0.40), 0.36, 1.0);
      } else {
        x += sx;
        z += sz;
        ao[i] = hn > 0.5 ? 0.96 : 0.48;
      }
      pos.setXYZ(i, x, y, z);
    }
    geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
    geo.computeVertexNormals();
    parts.push(geo);
  }
  return finalizeMergedFormation(parts);
}

/**
 * One free-standing hoodoo, 1 unit tall and about 1 across: a flared foot and an uneven column whose hard bands stand
 * a little proud of the soft ones, with a blocky caprock on some. The bands differ per seed. Light enough to stand in
 * rows (section 2a of `buildBiomeFormations`).
 */
function buildHoodooSpireGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const rng = new SeededRandom(`hoodoo-spire-${seed}`);
  // [height, radius, AO] up the spire; each band is a proud lip and a slightly recessed bed above it
  const rings: [number, number, number][] = [[-0.25, 0.66, 0.5], [0, 0.52, 0.65], [0.09, 0.42, 0.8]];
  const bands = highDetail ? 6 : 4;
  let h = 0.12;
  const widths = Array.from({ length: bands }, () => rng.range(0.4, 1.6));
  const total = widths.reduce((a, b) => a + b, 0);
  for (const w of widths) {
    const dh = (w / total) * 0.68;
    const r = 0.4 - h * 0.24 + rng.range(-0.035, 0.035);
    rings.push([h + dh * 0.08, r, 0.95], [h + dh * 0.5, r * rng.range(0.93, 1.02), 0.92], [h + dh * 0.86, r * rng.range(0.7, 0.88), 0.68]);
    h += dh;
  }
  const cap = rng.range(0.2, 0.27);
  rings.push([0.82, cap * 0.8, 0.6], [0.85, cap, 0.85], [0.94, cap * 0.92, 1], [1, cap * 0.55, 1]);

  const segs = highDetail ? 10 : 7;
  const pos: number[] = [];
  const ao: number[] = [];
  const index: number[] = [];
  const lean = rng.range(0, Math.PI * 2);
  for (const [y, r, a] of rings) {
    // The column leans and wanders a little on its way up
    const ox = Math.sin(y * 4.1 + lean) * 0.05;
    const oz = Math.cos(y * 3.3 + lean) * 0.05;
    for (let k = 0; k < segs; k++) {
      const ang = (k / segs) * Math.PI * 2 + 0.25 * Math.sin(k * 2.7 + seed);
      const c = Math.cos(ang);
      const z = Math.sin(ang);
      // Mostly the same from foot to top, so the sides are ribs and faces rather than a turned column
      const rib = fNoise3(c * 1.7 + 3.1, y * 0.8, z * 1.7 + 7.7, seed);
      const chip = fNoise3(c * 3.1, y * 7.0, z * 3.1, seed + 9);
      const rr = r * (0.6 + 0.62 * rib + 0.26 * chip);
      pos.push(c * rr + ox, y, z * rr + oz);
      ao.push(a);
    }
  }
  const top = pos.length / 3;
  pos.push(Math.sin(4.1 + lean) * 0.05, 1.015, Math.cos(3.3 + lean) * 0.05);
  ao.push(1);
  for (let j = 0; j < rings.length - 1; j++) {
    for (let k = 0; k < segs; k++) {
      const a = j * segs + k;
      const b = j * segs + ((k + 1) % segs);
      index.push(a, a + segs, b, b, a + segs, b + segs);
    }
  }
  const last = (rings.length - 1) * segs;
  for (let k = 0; k < segs; k++) index.push(last + k, top, last + ((k + 1) % segs));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aVertexAO', new THREE.Float32BufferAttribute(ao, 1));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return finalizeMergedFormation([geo]);
}

/**
 * Broad sweeping monolithic Navajo sandstone temple buttress / fin for Vermilion & Kaibab.
 * Deep flared root skirt (y = -0.38..0) prevents exposed floating bases on sheer cliff walls.
 */
function buildNavajoFinGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 20 : 10;
  const hSegs = highDetail ? 18 : 9;
  const geo = new THREE.CylinderGeometry(0.58, 1.24, 1.38, radSegs, hSegs, false);
  geo.translate(0, 0.31, 0); // spans y = -0.38 .. +1.0
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 2.2, h * 3.0, z * 2.2, seed, 3) - 0.5;
      const rootFlare = y < 0 ? 1.0 + Math.abs(y) * 0.45 : 1.0;
      // Broad monolithic Zion-style temple buttress (wide seated base, sculpted dome crest — never a skinny pencil!)
      const finX = 1.55 * (1.0 - Math.pow(h, 1.8) * 0.34) * rootFlare;
      const finZ = 0.88 * (1.0 - Math.pow(h, 1.4) * 0.36) * rootFlare;
      const verticalScour = 1.0 + 0.14 * Math.sin(ang * 4.0 + h * 1.4 + n * 2.8);
      x = x * finX * verticalScour * (1.0 + n * 0.24);
      z = z * finZ * (1.0 + n * 0.22);
      if (h > 0.80) {
        const domeT = (h - 0.80) / 0.20;
        y += Math.cos(Math.min(1, r) * Math.PI * 0.5) * 0.14 * domeT;
      }
      ao[i] = clamp(0.55 + h * 0.42 + n * 0.25, 0.38, 1.0);
    } else {
      y += h > 0.5 ? 0.12 : 0;
      ao[i] = h > 0.5 ? 1.0 : 0.48;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Painted Desert / Badlands steeply rain-rilled bentonite clay mound topped with a fractured caprock slab.
 */
function buildBadlandMoundGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 22 : 11;
  const hSegs = highDetail ? 14 : 7;
  const parts: THREE.BufferGeometry[] = [];

  // 1. Fluted rain-rilled badland clay cone-mound (deep flared root skirt below y=0)
  const mound = new THREE.CylinderGeometry(0.36, 1.32, 1.20, radSegs, hSegs, false);
  mound.translate(0, 0.26, 0);
  const pos = mound.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y / 0.86, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 2.5, h * 3.0, z * 2.5, seed, 3) - 0.5;
      // Sharp downslope badland rain rills (classic Painted Desert / Chinle badland fluting!)
      const rill = Math.abs(Math.sin(ang * 6.0 + n * 2.4)) * 0.22 + Math.abs(Math.sin(ang * 11.0 - n * 1.8)) * 0.10;
      const apron = 1.0 + Math.pow(1.0 - h, 2.2) * 0.35;
      const sc = apron * (0.86 + rill) * (1.0 + n * 0.22);
      x *= sc * 1.24;
      z *= sc * 0.96;
      ao[i] = clamp(0.50 + rill * 1.4 + h * 0.30, 0.36, 1.0);
    } else {
      ao[i] = h > 0.5 ? 0.85 : 0.46;
    }
    pos.setXYZ(i, x, y, z);
  }
  mound.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  mound.computeVertexNormals();
  parts.push(mound);

  // 2. Resistant overhanging tabular sandstone caprock hat sitting atop the clay pedestal
  const cap = new THREE.CylinderGeometry(0.46, 0.48, 0.17, highDetail ? 12 : 7, 2, false);
  cap.translate(0, 0.88, 0);
  const cPos = cap.attributes.position as THREE.BufferAttribute;
  const cAo = new Float32Array(cPos.count);
  for (let i = 0; i < cPos.count; i++) {
    let x = cPos.getX(i);
    let y = cPos.getY(i);
    let z = cPos.getZ(i);
    const n = fNoise3(x * 4.5, y * 4.5, z * 4.5, seed + 88) - 0.5;
    x *= 1.22 + n * 0.26;
    z *= 0.98 + n * 0.24;
    y += n * 0.035;
    cPos.setXYZ(i, x, y, z);
    cAo[i] = y < 0.84 ? 0.56 : 0.96;
  }
  cap.setAttribute('aVertexAO', new THREE.BufferAttribute(cAo, 1));
  cap.computeVertexNormals();
  parts.push(cap);

  return finalizeMergedFormation(parts);
}

/**
 * Water-carved sinuous slot-canyon marble rib & stepped travertine alcove for Marble Chasm.
 */
function buildMarbleRibGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 20 : 10;
  const hSegs = highDetail ? 18 : 9;
  const geo = new THREE.CylinderGeometry(0.56, 1.18, 1.36, radSegs, hSegs, false);
  geo.translate(0, 0.32, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 2.0, h * 2.8, z * 2.0, seed, 3) - 0.5;
      // Smooth undulating horizontal water-carved slot grooves (Antelope / Marble Canyon flow curves)
      const wave = 1.0 + 0.22 * Math.sin(h * Math.PI * 5.5 + ang * 0.8 + n * 2.2);
      const twistX = Math.sin(h * Math.PI * 1.5 + seed) * 0.16;
      const twistZ = Math.cos(h * Math.PI * 1.3 + seed) * 0.10;
      x = x * 1.32 * wave + twistX;
      z = z * 0.78 * wave + twistZ;
      ao[i] = clamp(0.56 + (wave - 0.78) * 0.85 + h * 0.25, 0.38, 1.0);
    } else {
      ao[i] = h > 0.5 ? 0.98 : 0.50;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Grand sculpted 3D natural sandstone arch spanning an open canyon gorge vista ("weenie" landmark).
 * Spans along local X from -span/2 to +span/2, rising to peakHeight at X = 0.
 */
function buildNaturalArchGeo(span: number, peakHeight: number, seed: number): THREE.BufferGeometry {
  const segs = 28;
  const radSegs = 12;
  const positions: number[] = [];
  const aos: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0..1 from left foot to right foot
    const u = t * 2 - 1; // -1..1
    const cx = u * (span * 0.5);
    const archH = Math.pow(Math.max(0, 1 - u * u), 0.78);
    const cy = archH * peakHeight - 4.0; // Embed feet 4m deep into canyon banks/ledges
    const cz = Math.sin(u * Math.PI) * span * 0.05;

    // Local tangent along arch curve
    const dt = 0.01;
    const u2 = Math.min(1, u + dt);
    const tx = (u2 - u) * (span * 0.5);
    const ty = (Math.pow(Math.max(0, 1 - u2 * u2), 0.78) - archH) * peakHeight;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;

    // Massive weathered abutments tapering to a dramatic rugged sandstone bridge span at the keystone
    const footFlare = 1.0 + Math.pow(Math.abs(u), 2.4) * 1.45;
    const rx = (2.1 + 1.1 * Math.abs(u)) * footFlare;
    const rz = (2.8 + 1.4 * Math.abs(u)) * footFlare;

    for (let r = 0; r < radSegs; r++) {
      const a = (r / radSegs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const crag = 1.0 + (fFbm3(cx * 0.14 + ca, cy * 0.14 + sa, cz * 0.14 + r * 0.3, seed, 3) - 0.5) * 0.34;
      const flatTop = ca > 0.35 ? 1.0 - (ca - 0.35) * 0.30 : 1.0;
      const wx = cx + nx * ca * rx * crag * flatTop;
      const wy = cy + ny * ca * rx * crag * flatTop;
      const wz = cz + sa * rz * crag;
      positions.push(wx, wy, wz);
      // Darken underside of the arch soffit and grounded foot bases for monumental weight
      const underAO = ca < 0 ? 0.58 + (1 + ca) * 0.36 : 0.94;
      const footAO = clamp(0.62 + archH * 0.38, 0.55, 1.0);
      aos.push(clamp(underAO * footAO, 0.38, 1.0));
    }
  }

  for (let i = 0; i < segs; i++) {
    const r0 = i * radSegs;
    const r1 = (i + 1) * radSegs;
    for (let r = 0; r < radSegs; r++) {
      const rn = (r + 1) % radSegs;
      indices.push(r0 + r, r0 + rn, r1 + r, r0 + rn, r1 + rn, r1 + r);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aVertexAO', new THREE.Float32BufferAttribute(aos, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Cleaved Dolomite / Alpine granite spire crag with steep jagged arête facets and mossy ledge pockets.
 */
function buildAlpineCragGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 16 : 9;
  const hSegs = highDetail ? 16 : 8;
  const geo = new THREE.CylinderGeometry(0.14, 1.22, 1.40, radSegs, hSegs, false);
  geo.translate(0, 0.32, 0); // spans y = -0.38 .. +1.02
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);
  const rng = new SeededRandom(`alpine-crag-${seed}`);
  const planes = Array.from({ length: 5 }, (_, i) => {
    const a = (i / 5) * Math.PI * 2 + rng.range(-0.30, 0.30);
    return { nx: Math.cos(a), nz: Math.sin(a), cut: rng.range(0.62, 0.88) };
  });

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 2.4, h * 3.2, z * 2.4, seed, 3) - 0.5;
      const rootFlare = y < 0 ? 1.0 + Math.abs(y) * 0.45 : 1.0;
      // Sharp cleaved Dolomite spire taper with angular vertical ribs
      const arete = 0.82 + 0.30 * Math.pow(Math.abs(Math.cos(ang * 2.0 + seed * 0.7)), 1.6);
      const diagShear = 1.0 + 0.14 * Math.sin(h * Math.PI * 3.0 + ang * 1.5);
      const sc = arete * diagShear * rootFlare * (1.0 + n * 0.26);
      x = x * sc * 1.28 + h * 0.16;
      z = z * sc * 0.92;
      for (const p of planes) {
        const d = x * p.nx + z * p.nz;
        const limit = p.cut * (1.0 - h * 0.62) * rootFlare;
        if (d > limit) {
          const push = (d - limit) * 0.86;
          x -= p.nx * push;
          z -= p.nz * push;
        }
      }
      ao[i] = clamp(0.50 + h * 0.48 + n * 0.22, 0.34, 1.0);
    } else {
      y += h > 0.5 ? 0.12 : 0;
      ao[i] = h > 0.5 ? 1.0 : 0.46;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Ice-scoured Alpine granite whaleback slab with smooth rounded-angular shoulders.
 */
function buildGlacialSlabGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 18 : 10;
  const hSegs = highDetail ? 14 : 7;
  const geo = new THREE.CylinderGeometry(0.42, 1.24, 1.32, radSegs, hSegs, false);
  geo.translate(0, 0.30, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 1.9, h * 2.4, z * 1.9, seed, 3) - 0.5;
      const rootFlare = y < 0 ? 1.0 + Math.abs(y) * 0.42 : 1.0;
      const dome = Math.pow(Math.max(0.05, 1.0 - h * 0.68), 0.72);
      const groove = 1.0 + 0.14 * Math.sin(ang * 3.0 + n * 2.0);
      x = x * 1.34 * dome * groove * rootFlare * (1.0 + n * 0.20) + Math.sin(h * 1.8) * 0.18;
      z = z * 0.90 * dome * rootFlare * (1.0 + n * 0.18);
      ao[i] = clamp(0.54 + h * 0.42 + n * 0.20, 0.36, 1.0);
    } else {
      ao[i] = h > 0.5 ? 0.98 : 0.48;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Himalayan glacial serac cluster: blocky leaning ice towers, blue in the crevasses between them, broken across by
 * old snow layers and capped with fresh snow (vertex colours, read by the serac material).
 */
function buildHimalayaSeracGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const rng = new SeededRandom(`himalaya-serac-${seed}`);
  const parts: THREE.BufferGeometry[] = [];
  const shards: [number, number, number, number, number][] = highDetail
    ? [
        [0.0, 0.0, 0.42, 1.0, 0.18],
        [0.44, 0.14, 0.34, 0.78, 0.24],
        [-0.42, -0.10, 0.32, 0.72, -0.16],
        [0.14, -0.44, 0.28, 0.56, 0.20],
        [-0.22, 0.42, 0.26, 0.62, -0.22],
      ]
    : [
        [0.0, 0.0, 0.46, 1.0, 0.18],
        [0.44, 0.12, 0.35, 0.76, 0.24],
        [-0.42, -0.10, 0.34, 0.70, -0.16],
      ];

  for (let s = 0; s < shards.length; s++) {
    const [cx, cz, rad, hScale, lean] = shards[s];
    const h = hScale * rng.range(0.90, 1.08);
    const geo = new THREE.CylinderGeometry(rad * 0.62, rad * 1.12, h + 0.36, highDetail ? 8 : 6, highDetail ? 7 : 3, false);
    geo.translate(0, (h - 0.36) * 0.5, 0);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const ao = new Float32Array(pos.count);
    const tint = new Float32Array(pos.count * 3);
    const yaw = rng.range(0, Math.PI * 2);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const hn = clamp(y / Math.max(0.01, h), 0, 1);
      const chip = (fNoise3((x + cx) * 4.2, y * 3.8, (z + cz) * 4.2, seed + s * 29) - 0.5) * 0.55 + 0.09 * Math.sin(hn * 17 + s * 2.1);
      const rx = (x * 1.18 * (1 + chip)) * cosY - (z * 0.84 * (1 + chip)) * sinY;
      const rz = (x * 1.18 * (1 + chip)) * sinY + (z * 0.84 * (1 + chip)) * cosY;
      x = rx + cx + hn * lean * 0.6;
      z = rz + cz + hn * lean * 0.3;
      if (hn > 0.85) y += rx * 0.4;
      pos.setXYZ(i, x, y, z);
      ao[i] = clamp(0.56 + hn * 0.44, 0.40, 1.0);
      const snow = clamp((hn - 0.8) / 0.15, 0, 1);
      const band = 0.86 + 0.14 * Math.sin(hn * 23 + chip * 9);
      const deep = clamp(0.25 + hn * 0.75, 0, 1);
      tint[i * 3] = (0.24 + 0.36 * deep) * band * (1 - snow) + 0.86 * snow;
      tint[i * 3 + 1] = (0.44 + 0.27 * deep) * band * (1 - snow) + 0.9 * snow;
      tint[i * 3 + 2] = (0.56 + 0.24 * deep) * band * (1 - snow) + 0.95 * snow;
    }
    geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
    geo.setAttribute('color', new THREE.BufferAttribute(tint, 3));
    parts.push(toCreasedNormals(geo, 0.5));
  }
  return finalizeMergedFormation(parts);
}

/**
 * Himalayan Steeply-Tilted Tectonic Gneiss Thrust Slab — cantilevered dark fractured mountain plate.
 */
function buildHimalayaThrustSlabGeo(seed: number, highDetail: boolean): THREE.BufferGeometry {
  const radSegs = highDetail ? 16 : 9;
  const hSegs = highDetail ? 16 : 8;
  const geo = new THREE.CylinderGeometry(0.26, 1.24, 1.42, radSegs, hSegs, false);
  geo.translate(0, 0.33, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const h = clamp(y, 0, 1);
    const r = Math.hypot(x, z);
    if (r > 0.005) {
      const ang = Math.atan2(z, x);
      const n = fFbm3(x * 2.6, h * 3.4, z * 2.6, seed, 3) - 0.5;
      const rootFlare = y < 0 ? 1.0 + Math.abs(y) * 0.48 : 1.0;
      const thrustStep = 0.88 + 0.24 * Math.sin((h * 4.5 + x * 1.4) * Math.PI);
      const knife = 0.80 + 0.32 * Math.abs(Math.cos(ang * 1.5 + 0.5));
      x = x * 1.46 * thrustStep * knife * rootFlare * (1.0 + n * 0.26) + h * 0.36;
      z = z * 0.72 * thrustStep * rootFlare * (1.0 + n * 0.22);
      ao[i] = clamp(0.46 + h * 0.50 + n * 0.24, 0.32, 1.0);
    } else {
      x += h * 0.36;
      y += h > 0.5 ? 0.10 : 0;
      ao[i] = h > 0.5 ? 0.98 : 0.44;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** One fallen-block shape (FallenBlockShapes.ts) as an indexed geometry with position, normal and aVertexAO. */
function buildFallenShapeGeo(kind: FallenShapeKind, highDetail: boolean): THREE.BufferGeometry {
  const m = buildFallenShape(kind, 1111, highDetail ? 2 : 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(m.ao, 1));
  geo.setIndex(new THREE.BufferAttribute(m.index, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

let cachedFallenGeos: { near: THREE.BufferGeometry[]; far: THREE.BufferGeometry[] } | null = null;

function getCachedFallenGeos(): { near: THREE.BufferGeometry[]; far: THREE.BufferGeometry[] } {
  cachedFallenGeos ??= {
    near: FALLEN_SHAPE_KINDS.map((k) => buildFallenShapeGeo(k, true)),
    far: FALLEN_SHAPE_KINDS.map((k) => buildFallenShapeGeo(k, false)),
  };
  return cachedFallenGeos;
}

interface CachedFormationGeos {
  near: Record<FormationArchetype, THREE.BufferGeometry>;
  far: Record<FormationArchetype, THREE.BufferGeometry>;
  bounds: Record<FormationArchetype, GeoLocalBounds>;
}
let cachedFormationGeos: CachedFormationGeos | null = null;

function getCachedFormationGeos(): CachedFormationGeos {
  if (cachedFormationGeos) return cachedFormationGeos;
  const near: Record<FormationArchetype, THREE.BufferGeometry> = {
    cliff_buttress: buildCliffButtressGeo(101, true),
    basalt_columns: buildBasaltColumnsGeo(202, true),
    bryce_hoodoo: buildBryceHoodooGeo(303, true),
    hoodoo_spire: buildHoodooSpireGeo(311, true),
    hoodoo_spire_b: buildHoodooSpireGeo(312, true),
    navajo_fin: buildNavajoFinGeo(404, true),
    badland_mound: buildBadlandMoundGeo(505, true),
    marble_rib: buildMarbleRibGeo(606, true),
    alpine_crag: toCreasedNormals(buildAlpineCragGeo(707, true), 0.42),
    glacial_slab: buildGlacialSlabGeo(808, true),
    himalaya_serac: buildHimalayaSeracGeo(909, true),
    himalaya_thrust_slab: toCreasedNormals(buildHimalayaThrustSlabGeo(1010, true), 0.42),
  };
  const far: Record<FormationArchetype, THREE.BufferGeometry> = {
    cliff_buttress: buildCliffButtressGeo(101, false),
    basalt_columns: buildBasaltColumnsGeo(202, false),
    bryce_hoodoo: buildBryceHoodooGeo(303, false),
    hoodoo_spire: buildHoodooSpireGeo(311, false),
    hoodoo_spire_b: buildHoodooSpireGeo(312, false),
    navajo_fin: buildNavajoFinGeo(404, false),
    badland_mound: buildBadlandMoundGeo(505, false),
    marble_rib: buildMarbleRibGeo(606, false),
    alpine_crag: toCreasedNormals(buildAlpineCragGeo(707, false), 0.42),
    glacial_slab: buildGlacialSlabGeo(808, false),
    himalaya_serac: buildHimalayaSeracGeo(909, false),
    himalaya_thrust_slab: toCreasedNormals(buildHimalayaThrustSlabGeo(1010, false), 0.42),
  };
  const bounds: Record<FormationArchetype, GeoLocalBounds> = {
    cliff_buttress: computeGeoLocalBounds(near.cliff_buttress),
    basalt_columns: computeGeoLocalBounds(near.basalt_columns),
    bryce_hoodoo: computeGeoLocalBounds(near.bryce_hoodoo),
    hoodoo_spire: computeGeoLocalBounds(near.hoodoo_spire),
    hoodoo_spire_b: computeGeoLocalBounds(near.hoodoo_spire_b),
    navajo_fin: computeGeoLocalBounds(near.navajo_fin),
    badland_mound: computeGeoLocalBounds(near.badland_mound),
    marble_rib: computeGeoLocalBounds(near.marble_rib),
    alpine_crag: computeGeoLocalBounds(near.alpine_crag),
    glacial_slab: computeGeoLocalBounds(near.glacial_slab),
    himalaya_serac: computeGeoLocalBounds(near.himalaya_serac),
    himalaya_thrust_slab: computeGeoLocalBounds(near.himalaya_thrust_slab),
  };
  cachedFormationGeos = { near, far, bounds };
  return cachedFormationGeos;
}

interface BiomeFormationRecipe {
  primaryWall: FormationArchetype;
  secondaryWall: FormationArchetype;
  gorgeFlank: FormationArchetype;
  wallSpacing: [number, number];
  oppositeSpacing: [number, number];
  scaleRange: { xz: [number, number]; y: [number, number] };
  hasChasmArch: boolean;
}

const BIOME_RECIPES: Record<CanyonBiomeId, BiomeFormationRecipe> = {
  kaibab: {
    primaryWall: 'cliff_buttress',
    secondaryWall: 'navajo_fin',
    gorgeFlank: 'cliff_buttress',
    wallSpacing: [18, 30],
    oppositeSpacing: [28, 46],
    scaleRange: { xz: [4.2, 7.6], y: [9, 17] },
    hasChasmArch: true,
  },
  vermilion: {
    primaryWall: 'navajo_fin',
    secondaryWall: 'cliff_buttress',
    gorgeFlank: 'navajo_fin',
    wallSpacing: [16, 28],
    oppositeSpacing: [26, 44],
    scaleRange: { xz: [4.8, 8.6], y: [11, 20] },
    hasChasmArch: true,
  },
  black_gorge: {
    primaryWall: 'basalt_columns',
    secondaryWall: 'cliff_buttress',
    gorgeFlank: 'basalt_columns',
    wallSpacing: [14, 24],
    oppositeSpacing: [24, 38],
    scaleRange: { xz: [3.6, 6.4], y: [8, 16] },
    hasChasmArch: false,
  },
  bryce: {
    primaryWall: 'bryce_hoodoo',
    secondaryWall: 'cliff_buttress',
    gorgeFlank: 'bryce_hoodoo',
    wallSpacing: [13, 22],
    oppositeSpacing: [22, 36],
    scaleRange: { xz: [3.4, 6.2], y: [8, 17] },
    hasChasmArch: true,
  },
  painted: {
    primaryWall: 'badland_mound',
    secondaryWall: 'cliff_buttress',
    gorgeFlank: 'badland_mound',
    wallSpacing: [18, 32],
    oppositeSpacing: [26, 44],
    scaleRange: { xz: [5.0, 9.2], y: [7, 13] },
    hasChasmArch: false,
  },
  marble: {
    primaryWall: 'marble_rib',
    secondaryWall: 'cliff_buttress',
    gorgeFlank: 'marble_rib',
    wallSpacing: [16, 26],
    oppositeSpacing: [24, 40],
    scaleRange: { xz: [4.4, 7.6], y: [9, 17] },
    hasChasmArch: false,
  },
  alpine_gorge: {
    primaryWall: 'alpine_crag',
    secondaryWall: 'glacial_slab',
    gorgeFlank: 'alpine_crag',
    wallSpacing: [18, 30],
    oppositeSpacing: [26, 44],
    scaleRange: { xz: [5.0, 9.0], y: [12, 24] },
    hasChasmArch: false,
  },
  himalaya: {
    primaryWall: 'himalaya_thrust_slab',
    secondaryWall: 'himalaya_serac',
    gorgeFlank: 'himalaya_serac',
    wallSpacing: [16, 28],
    oppositeSpacing: [24, 40],
    scaleRange: { xz: [4.6, 8.6], y: [11, 23] },
    hasChasmArch: false,
  },
};

const ALL_ARCHETYPES: readonly FormationArchetype[] = [
  'cliff_buttress',
  'basalt_columns',
  'bryce_hoodoo',
  'hoodoo_spire',
  'hoodoo_spire_b',
  'navajo_fin',
  'badland_mound',
  'marble_rib',
  'alpine_crag',
  'glacial_slab',
  'himalaya_serac',
  'himalaya_thrust_slab',
];

/**
 * Monumental 19th-century Abandoned Canyon Timber Ore-Tramway / Mining Headframe Tower ("weenie" vista landmark).
 * Stands ~24m tall on a dramatic canyon overlook spur with spoked pulley sheave wheel & cross-braced A-frame legs.
 */
function buildMiningHeadframeGeo(): { woodGeo: THREE.BufferGeometry; ironGeo: THREE.BufferGeometry } {
  const woodParts: THREE.BufferGeometry[] = [];
  const ironParts: THREE.BufferGeometry[] = [];
  const H = 22.0;
  const baseSpread = 5.4;
  const topSpread = 1.8;

  // 4 towering battered timber A-frame legs anchored deeply into canyon rock
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p0 = new THREE.Vector3(sx * baseSpread, -5.0, sz * baseSpread * 0.85);
      const p1 = new THREE.Vector3(sx * topSpread, H, sz * topSpread * 0.85);
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const leg = new THREE.BoxGeometry(0.46, dir.length(), 0.46);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      leg.applyMatrix4(new THREE.Matrix4().compose(p0.clone().lerp(p1, 0.5), q, new THREE.Vector3(1, 1, 1)));
      woodParts.push(leg);
    }
  }

  // 3 stepped cross-braced timber truss bays & cantilevered ore-chute platform
  for (let b = 0; b < 3; b++) {
    const y = 4.5 + b * 6.0;
    const t = y / H;
    const w = baseSpread + (topSpread - baseSpread) * t;
    for (const side of [-1, 1]) {
      woodParts.push(new THREE.BoxGeometry(w * 2.05, 0.34, 0.34).translate(0, y, side * w * 0.85));
      woodParts.push(new THREE.BoxGeometry(0.34, 0.34, w * 1.75).translate(side * w, y, 0));
      woodParts.push(new THREE.BoxGeometry(w * 2.1, 0.22, 0.22).rotateZ(0.62).translate(0, y - 2.6, side * w * 0.88));
      woodParts.push(new THREE.BoxGeometry(w * 2.1, 0.22, 0.22).rotateZ(-0.62).translate(0, y - 2.6, side * w * 0.88));
    }
  }
  // Crown pulley house cap beams & angled ore-chute trough
  woodParts.push(new THREE.BoxGeometry(5.2, 0.44, 4.4).translate(0, H + 0.2, 0));
  woodParts.push(new THREE.BoxGeometry(9.5, 0.42, 2.2).rotateZ(-0.48).translate(5.2, 7.2, 0));

  // Giant iron spoked headframe sheave wheel crowning the tower
  const wheelR = 2.4;
  ironParts.push(new THREE.TorusGeometry(wheelR, 0.16, 8, 20).translate(0, H + 1.8, 0));
  ironParts.push(new THREE.CylinderGeometry(0.38, 0.38, 1.4, 10).rotateX(Math.PI * 0.5).translate(0, H + 1.8, 0));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ironParts.push(new THREE.BoxGeometry(0.14, wheelR * 1.95, 0.14).rotateZ(a).translate(0, H + 1.8, 0));
  }

  const mergeClean = (list: THREE.BufferGeometry[]) => {
    const norm = list.map((g) => {
      const ng = g.index ? g.toNonIndexed() : g;
      ng.computeVertexNormals();
      return ng;
    });
    const m = mergeGeometries(norm, false)!;
    list.forEach((g) => g.dispose());
    norm.forEach((g) => g.dispose());
    return m;
  };
  return { woodGeo: mergeClean(woodParts), ironGeo: mergeClean(ironParts) };
}

/**
 * Alpine Gorge Hero Landmark: Swiss Timber & Steel Mountain Cable-Car Pylon / High Refuge Watchtower (~24m tall).
 */
function buildAlpineCablePylonGeo(): { stoneGeo: THREE.BufferGeometry; steelGeo: THREE.BufferGeometry; roofGeo: THREE.BufferGeometry } {
  const stoneParts: THREE.BufferGeometry[] = [];
  const steelParts: THREE.BufferGeometry[] = [];
  const roofParts: THREE.BufferGeometry[] = [];

  // Heavy dry-stone masonry pedestal anchored into alpine rock
  stoneParts.push(new THREE.BoxGeometry(7.2, 8.0, 6.2).translate(0, 1.0, 0));
  // Steeply pitched red-slate alpine refuge chalet roof beside the pylon
  roofParts.push(new THREE.ConeGeometry(5.6, 3.8, 4).rotateY(Math.PI * 0.25).translate(0, 6.8, 0));

  // Towering lattice steel cable-car pylon rising cleanly above the refuge
  const H = 23.0;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p0 = new THREE.Vector3(sx * 2.8, 4.0, sz * 2.4);
      const p1 = new THREE.Vector3(sx * 0.9, H, sz * 0.9);
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const leg = new THREE.BoxGeometry(0.32, dir.length(), 0.32);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      leg.applyMatrix4(new THREE.Matrix4().compose(p0.clone().lerp(p1, 0.5), q, new THREE.Vector3(1, 1, 1)));
      steelParts.push(leg);
    }
  }
  for (let b = 0; b < 4; b++) {
    const y = 7.5 + b * 4.2;
    const t = (y - 4.0) / (H - 4.0);
    const w = 2.8 + (0.9 - 2.8) * t;
    steelParts.push(new THREE.BoxGeometry(w * 2.1, 0.24, 0.24).translate(0, y, w * 0.85));
    steelParts.push(new THREE.BoxGeometry(w * 2.1, 0.24, 0.24).translate(0, y, -w * 0.85));
    steelParts.push(new THREE.BoxGeometry(0.24, 0.24, w * 1.8).translate(w, y, 0));
    steelParts.push(new THREE.BoxGeometry(0.24, 0.24, w * 1.8).translate(-w, y, 0));
  }
  // Wide cable-car saddle crossarm with twin sheave wheels
  steelParts.push(new THREE.BoxGeometry(10.5, 0.52, 0.85).translate(0, H, 0));
  steelParts.push(new THREE.TorusGeometry(1.1, 0.14, 7, 16).translate(-4.6, H + 0.6, 0));
  steelParts.push(new THREE.TorusGeometry(1.1, 0.14, 7, 16).translate(4.6, H + 0.6, 0));

  const mergeClean = (list: THREE.BufferGeometry[]) => {
    const norm = list.map((g) => {
      const ng = g.index ? g.toNonIndexed() : g;
      ng.computeVertexNormals();
      return ng;
    });
    const m = mergeGeometries(norm, false)!;
    list.forEach((g) => g.dispose());
    norm.forEach((g) => g.dispose());
    return m;
  };
  return { stoneGeo: mergeClean(stoneParts), steelGeo: mergeClean(steelParts), roofGeo: mergeClean(roofParts) };
}

/**
 * Himalayan Pass Hero Landmark: Monumental Whitewashed Tibetan Stone Chorten / Stupa Cairn with Gilded Spire (~22m tall).
 */
function buildHimalayaChortenGeo(): { whiteGeo: THREE.BufferGeometry; goldGeo: THREE.BufferGeometry; crimsonGeo: THREE.BufferGeometry } {
  const whiteParts: THREE.BufferGeometry[] = [];
  const goldParts: THREE.BufferGeometry[] = [];
  const crimsonParts: THREE.BufferGeometry[] = [];

  // Stepped square stone plinth anchored deep into mountain rock
  whiteParts.push(new THREE.BoxGeometry(9.2, 6.4, 9.2).translate(0, 0.4, 0));
  whiteParts.push(new THREE.BoxGeometry(7.2, 2.2, 7.2).translate(0, 4.7, 0));
  whiteParts.push(new THREE.BoxGeometry(5.6, 1.6, 5.6).translate(0, 6.6, 0));
  // Iconic bell-shaped whitewashed Bumpa dome
  whiteParts.push(new THREE.CylinderGeometry(3.2, 2.5, 4.6, 16).translate(0, 9.7, 0));
  whiteParts.push(new THREE.SphereGeometry(3.2, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).translate(0, 11.9, 0));

  // Crimson monastery band & Harmika eye-box
  crimsonParts.push(new THREE.BoxGeometry(7.35, 0.65, 7.35).translate(0, 5.5, 0));
  crimsonParts.push(new THREE.BoxGeometry(2.6, 1.9, 2.6).translate(0, 15.6, 0));

  // Tapered golden 13-ring Chorten spire & sun-crescent finial
  goldParts.push(new THREE.ConeGeometry(1.45, 5.6, 12).translate(0, 19.3, 0));
  goldParts.push(new THREE.TorusGeometry(0.95, 0.18, 8, 16).rotateX(Math.PI * 0.5).translate(0, 21.8, 0));
  goldParts.push(new THREE.SphereGeometry(0.55, 10, 8).translate(0, 22.8, 0));

  const mergeClean = (list: THREE.BufferGeometry[]) => {
    const norm = list.map((g) => {
      const ng = g.index ? g.toNonIndexed() : g;
      ng.computeVertexNormals();
      return ng;
    });
    const m = mergeGeometries(norm, false)!;
    list.forEach((g) => g.dispose());
    norm.forEach((g) => g.dispose());
    return m;
  };
  return { whiteGeo: mergeClean(whiteParts), goldGeo: mergeClean(goldParts), crimsonGeo: mergeClean(crimsonParts) };
}

/**
 * Traditional Alpine Wooden Chalet / Mountain Pasture Hut (steep overhanging gable roof, dark timber upper story, stone base).
 */
function buildAlpineChaletGeo(): {
  stoneGeo: THREE.BufferGeometry;
  timberGeo: THREE.BufferGeometry;
  roofGeo: THREE.BufferGeometry;
} {
  const stoneParts: THREE.BufferGeometry[] = [];
  const timberParts: THREE.BufferGeometry[] = [];
  const roofParts: THREE.BufferGeometry[] = [];

  // Deep grounded stone cellar foundation so mountain slopes never leave a corner floating
  stoneParts.push(new THREE.BoxGeometry(6.8, 4.4, 8.6).translate(0, 0.2, 0));
  // Warm alpine timber living floor & front balcony
  timberParts.push(new THREE.BoxGeometry(6.6, 2.8, 8.4).translate(0, 3.6, 0));
  timberParts.push(new THREE.BoxGeometry(7.0, 0.9, 1.4).translate(0, 2.9, 4.6));
  // Broad overhanging pitched Alpine chalet gable roof
  roofParts.push(new THREE.BoxGeometry(5.2, 0.28, 10.2).rotateZ(0.48).translate(-2.1, 6.0, 0));
  roofParts.push(new THREE.BoxGeometry(5.2, 0.28, 10.2).rotateZ(-0.48).translate(2.1, 6.0, 0));

  const mergeClean = (list: THREE.BufferGeometry[]) => {
    const norm = list.map((g) => {
      const ng = g.index ? g.toNonIndexed() : g;
      ng.computeVertexNormals();
      return ng;
    });
    const m = mergeGeometries(norm, false)!;
    list.forEach((g) => g.dispose());
    norm.forEach((g) => g.dispose());
    return m;
  };
  return {
    stoneGeo: mergeClean(stoneParts),
    timberGeo: mergeClean(timberParts),
    roofGeo: mergeClean(roofParts),
  };
}

/**
 * Builds instanced biome-specific cliff kitbash buttresses, hoodoo clusters, hexagonal basalt stacks,
 * Navajo fins, badland mounds, marble slot ribs, grand chasm arches, and hero sightline landmarks.
 */
interface FallenBlock {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  tiltX: number;
  tiltZ: number;
  waterY: number;
  groundY: number;
  /** Index into FALLEN_SHAPE_KINDS. */
  variant: number;
  /** Strata metres (dip included) of the block's centre where it broke off the cliff above its contact. */
  srcH: number;
  /** Bed normal in the block's own frame: (bedX, 1, bedZ). Small for blocks lying on a bedding face. */
  bedX: number;
  bedZ: number;
}

/** Shape weights (FALLEN_SHAPE_KINDS order: block, wedge, slab, chunk, split) for main blocks and split-off pieces. */
const FALLEN_MAIN_SHAPES = [0.3, 0.15, 0.2, 0.15, 0.2];
const FALLEN_PIECE_SHAPES = [0.2, 0.25, 0.1, 0.3, 0.15];
/** Small pieces stay chunky: shortest edge at least this fraction of the longest (no planks). */
const FALLEN_PIECE_MIN_ASPECT = 0.62;
/** A piece sunk deeper than this fraction of its height would show as a thin sliver: left out. */
const FALLEN_PIECE_MAX_SINK = 0.45;
/** Pieces sink only this fraction of their drawn 20-40 % (12-24 %), so they show as chunks, not slivers. */
const FALLEN_PIECE_SINK_SCALE = 0.6;

/** Strata metres between sampled terrain rows (doubled on mobile lite: half the clusters). */
const FALLEN_ROW_STEP = 5.0;
const FALLEN_CHANCE = 0.8;
/** Clusters (each 1 main block + up to 5 split-off pieces, one instance per piece). */
const FALLEN_MAX = 480;
/** Wall vertices this gentle (ny = cos 52 deg) count as the bench below a contact where a cluster is tried. */
const FALLEN_BENCH_NY = 0.62;
/** Steepest ground a block rests on (ny = cos 45.6 deg); steeper and it would have tumbled on. */
const FALLEN_REST_NY = 0.7;
/** The cliff that shed a cluster: a wall vertex this steep (ny = cos 60 deg) just above the contact. */
const FALLEN_CLIFF_NY = 0.5;

const fbQuat = new THREE.Quaternion();
const fbYaw = new THREE.Quaternion();
const fbEuler = new THREE.Euler();
const fbUp = new THREE.Vector3(0, 1, 0);
const fbN = new THREE.Vector3();
const fbCorner = new THREE.Vector3();

/**
 * Fallen block clusters on the benches at the foot of hard cliffs: wherever a wall column of the rendered terrain
 * crosses a hard-over-soft contact (`findTalusContacts`, the same contacts the kernel's talus aprons use) and the
 * hard bed above it stands as a cliff (a wall vertex steeper than 60 deg within four vertices above the contact,
 * at least the block's size higher), a cluster may sit on the slope just below it. The main block's edge is
 * 0.3-0.8 x the thickness of the cliff's lowest bed (`StrataBeds`), capped at 12 m; where it cannot rest at the seat
 * it rolls on down the column (up to 2.2 wall vertices) to the first spot where it can. 2-5 split-off pieces lie
 * around it, mostly downhill. Each piece is seated on the ground under it the way a block comes to rest: its shortest
 * edge along the ground normal (so its long axes lie in the slope, never on end), the four corners of its bottom
 * face no higher than the ground and the whole block sunk 18-32 % of its height (pieces 12-24 %, chunky: no edge
 * under 0.62 x the longest, and left out when sunk past 45 %, where only a sliver would show). A piece whose ground
 * is steeper than 45 deg, falls away under its footprint (a drop edge) or touches a rideable lane, bridge or jump arc
 * (`TrackClearanceIndex`) is left out; a cluster whose main block fails is dropped. Each placed block then draws its
 * shape (`FallenBlockShapes`), the height on the cliff it broke from (`srcH`, within the cliff's visible height and
 * 30 m above the contact) and its bed tilt (most lie on a bedding face, some on their side) for the fallen-block rock
 * material. Own salted rngs (seats, pieces, shapes), so the other formations keep their places and the shape draws
 * never move a block. Returns the pieces per formation chunk.
 */
function placeFallenBlocks(
  path: CanyonPath,
  theme: CanyonTheme,
  worldGeo: CanyonWorldGeometry,
  clearance: TrackClearanceIndex,
  isMobileLite: boolean,
  chunkCount: number,
  chunkSpan: number
): FallenBlock[][] {
  const out: FallenBlock[][] = Array.from({ length: chunkCount }, () => []);
  // Mountain profiles have no strata contacts driving their walls (and no talus aprons): no blocks
  if (theme.terrainProfile !== 'canyon') return out;
  const spanM = Math.max(180, path.strataMaxY);
  const contacts = findTalusContacts(theme.formations, spanM);
  if (contacts.length === 0) return out;
  const beds = createBedTable({ formations: theme.formations }, path.seed, path.strataMaxY);
  const rng = new SeededRandom(`${path.seed}-fallen-blocks-v1`);
  const pieceRng = new SeededRandom(`${path.seed}-fallen-pieces-v1`);
  // Shape, source bed and bedding tilt of each placed block: drawn only once a block is in, from its own stream,
  // so the seats and pieces above stay exactly where they were
  const shapeRng = new SeededRandom(`${path.seed}-fallen-shape-v1`);
  const pickShape = (weights: number[]): number => {
    let u = shapeRng.next();
    for (let i = 0; i < weights.length; i++) {
      u -= weights[i];
      if (u < 0) return i;
    }
    return weights.length - 1;
  };
  /** Shape and source for a block of height h shed by contact ct's cliff (visible `cliffM` metres above it). */
  const dress = (b: FallenBlock, h: number, contactH: number, cliffM: number, weights: number[], sideChance: number) => {
    b.variant = pickShape(weights);
    b.srcH = contactH + h * 0.5 + shapeRng.next() * Math.max(0, cliffM - h);
    if (shapeRng.chance(sideChance)) {
      // Came to rest on its side: beds stand steeply across it
      b.bedX = (shapeRng.chance(0.5) ? -1 : 1) * shapeRng.range(2.5, 6);
      b.bedZ = shapeRng.range(-0.6, 0.6);
    } else {
      b.bedX = shapeRng.range(-0.14, 0.14);
      b.bedZ = shapeRng.range(-0.14, 0.14);
    }
  };
  const rowStep = FALLEN_ROW_STEP * (isMobileLite ? 2 : 1);
  const maxCount = isMobileLite ? FALLEN_MAX / 2 : FALLEN_MAX;
  const maxPieces = isMobileLite ? 3 : 5;
  const maxS = path.isCircuit ? path.totalLength : path.totalLength + 340;

  // Formation chunk centres, as buildBiomeFormations computes them (circuits cull chunks by distance)
  const centres: { x: number; z: number }[] = [];
  if (path.isCircuit) {
    for (let ci = 0; ci < chunkCount; ci++) {
      const a = path.samplePath(Math.min(path.totalLength, ci * chunkSpan), 'main').trailPos;
      const m = path.samplePath(Math.min(path.totalLength, (ci + 0.5) * chunkSpan), 'main').trailPos;
      const b = path.samplePath(Math.min(path.totalLength, (ci + 1) * chunkSpan), 'main').trailPos;
      centres.push({ x: (a.x + m.x + b.x) / 3, z: (a.z + m.z + b.z) / 3 });
    }
  }
  const chunkFor = (rowS: number, x: number, z: number): number => {
    if (!path.isCircuit) return rowS < 0 || rowS >= maxS ? -1 : Math.min(chunkCount - 1, Math.floor(rowS / chunkSpan));
    let best = -1;
    let bestD = 150 * 150;
    for (let ci = 0; ci < centres.length; ci++) {
      const d = (centres[ci].x - x) ** 2 + (centres[ci].z - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = ci;
      }
    }
    return best;
  };
  const nearBridge = (rowS: number): boolean =>
    !path.isCircuit && path.bridges.some((br) => rowS > br.sStart - 16 && rowS < br.sEnd + 16);

  // Ground under (x, z): the top surface of the rendered terrain chunk, searched only in a window of its grid
  // around the seat vertex (rows gr0..gr1, columns gc0..gc1), with the kernel's (a, b, d) / (b, e, d)
  // triangulation. Much cheaper than sampleTerrainSurface, which scans whole chunks; a spot outside the window
  // (or off this chunk) has no ground and its block is left out.
  let gP: Float32Array = new Float32Array(0);
  let gCols = 0;
  let gr0 = 0;
  let gr1 = 0;
  let gc0 = 0;
  let gc1 = 0;
  const gHit = { y: 0, nx: 0, ny: 1, nz: 0 };
  let gFound = false;
  const gTri = (x: number, z: number, ia: number, ib: number, ic: number, minY: number, maxY: number) => {
    const ax = gP[ia], ay = gP[ia + 1], az = gP[ia + 2];
    const v0x = gP[ic] - ax, v0z = gP[ic + 2] - az;
    const v1x = gP[ib] - ax, v1z = gP[ib + 2] - az;
    const den = v0x * v1z - v0z * v1x;
    if (Math.abs(den) < 1e-7) return;
    const v2x = x - ax, v2z = z - az;
    const u = (v2x * v1z - v2z * v1x) / den;
    const v = (v0x * v2z - v0z * v2x) / den;
    if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) return;
    const e1y = gP[ib + 1] - ay;
    const e2y = gP[ic + 1] - ay;
    const y = ay + v * e1y + u * e2y;
    if (y > maxY || y < minY || (gFound && y <= gHit.y)) return;
    let nx = e1y * v0z - v1z * e2y;
    let ny = v1z * v0x - v1x * v0z;
    let nz = v1x * e2y - e1y * v0x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return;
    const sg = ny < 0 ? -1 / len : 1 / len;
    nx *= sg;
    ny *= sg;
    nz *= sg;
    gFound = true;
    gHit.y = y;
    gHit.nx = nx;
    gHit.ny = ny;
    gHit.nz = nz;
  };
  /** Highest ground under (x, z) from 40 m below to 12 m above refY, or null. The result is reused: read it at once. */
  const groundAt = (x: number, z: number, refY: number): typeof gHit | null => {
    gFound = false;
    const minY = refY - 40;
    const maxY = refY + 12;
    for (let r = gr0; r < gr1; r++) {
      for (let c = gc0; c < gc1; c++) {
        const ia = (r * gCols + c) * 3;
        const ib = ia + 3;
        const id = ia + gCols * 3;
        const ie = id + 3;
        if (x < Math.min(gP[ia], gP[ib], gP[id], gP[ie]) - 0.05 || x > Math.max(gP[ia], gP[ib], gP[id], gP[ie]) + 0.05) continue;
        if (z < Math.min(gP[ia + 2], gP[ib + 2], gP[id + 2], gP[ie + 2]) - 0.05 || z > Math.max(gP[ia + 2], gP[ib + 2], gP[id + 2], gP[ie + 2]) + 0.05) continue;
        gTri(x, z, ia, ib, id, minY, maxY);
        gTri(x, z, ib, ie, id, minY, maxY);
      }
    }
    return gFound ? gHit : null;
  };

  /**
   * Seats one block of edges (w, h, d) at (x, z) on the ground: turned so its h edge follows the ground normal
   * (plus a small hashed wobble), yawed about it, its bottom-face corners pushed down to the ground and then
   * sunk by sinkFrac x h. Null when the ground there is too steep, missing or falls away under the footprint.
   */
  const seat = (
    x: number,
    z: number,
    refY: number,
    w: number,
    h: number,
    d: number,
    yaw: number,
    wobX: number,
    wobZ: number,
    sinkFrac: number,
    maxDrop = 0.75
  ): FallenBlock | null => {
    const g = groundAt(x, z, refY);
    if (!g || g.ny < FALLEN_REST_NY) return null;
    const gy = g.y;
    fbN.set(g.nx + wobX, g.ny, g.nz + wobZ).normalize();
    fbQuat.setFromUnitVectors(fbUp, fbN);
    fbYaw.setFromAxisAngle(fbUp, yaw);
    fbQuat.multiply(fbYaw);
    // Block centre with the bottom face's centre on the ground point
    const cx = x + fbN.x * h * 0.5;
    const cy = gy + fbN.y * h * 0.5;
    const cz = z + fbN.z * h * 0.5;
    let maxGap = -Infinity;
    let minGap = Infinity;
    for (let k = 0; k < 4; k++) {
      fbCorner.set((k & 1 ? 0.5 : -0.5) * w, -0.5 * h, (k & 2 ? 0.5 : -0.5) * d).applyQuaternion(fbQuat);
      const px = cx + fbCorner.x;
      const pz = cz + fbCorner.z;
      const gc = groundAt(px, pz, gy);
      if (!gc) return null;
      const gap = cy + fbCorner.y - gc.y;
      if (gap > maxGap) maxGap = gap;
      if (gap < minGap) minGap = gap;
    }
    // Ground falling away (or rising) under the footprint by more than the block can bridge: a ledge edge
    if (maxGap - minGap > h * 0.9) return null;
    const drop = Math.max(0, maxGap) + h * sinkFrac;
    if (drop > h * maxDrop) return null;
    fbEuler.setFromQuaternion(fbQuat, 'YXZ');
    return {
      x: cx,
      y: cy - drop,
      z: cz,
      sx: w,
      sy: h,
      sz: d,
      yaw: fbEuler.y,
      tiltX: fbEuler.x,
      tiltZ: fbEuler.z,
      waterY: -999,
      groundY: gy,
      variant: 0,
      srcH: 0,
      bedX: 0,
      bedZ: 0,
    };
  };
  const clearOfTrack = (b: FallenBlock): boolean => {
    const r = 0.5 * Math.hypot(b.sx, b.sy, b.sz);
    return !clearance.overlapsTrack(b.x, b.z, r, b.y - r, b.y + r, 3.0);
  };

  const placed: { x: number; z: number; r: number }[] = [];
  let count = 0;
  for (const tc of worldGeo.terrainColliders) {
    const geo = worldGeo.chunks.find((c) => c.sStart === tc.sStart && c.sEnd === tc.sEnd)?.mesh.geometry;
    const trailAttr = geo?.getAttribute('aTrailInfo');
    const normalAttr = geo?.getAttribute('normal');
    if (!trailAttr || !normalAttr) continue;
    const T = trailAttr.array as Float32Array;
    const N = normalAttr.array as Float32Array;
    const P = tc.positions;
    const cols = tc.totalCols;
    const rows = tc.numRows;
    gP = P;
    gCols = cols;
    const isWall = (v: number) => Math.abs(Math.abs(T[v * 4]) - 1.2) < 0.01;
    const rowLen = (tc.sEnd - tc.sStart) / Math.max(1, rows - 1);
    const stride = Math.max(1, Math.round(rowStep / Math.max(0.5, rowLen)));
    for (let r = rng.int(0, stride - 1); r < rows; r += stride) {
      const rowS = tc.sStart + r * rowLen;
      if (nearBridge(rowS)) continue;
      const inRow = (v: number) => v >= r * cols && v < (r + 1) * cols;
      for (let c = 0; c + 1 < cols; c++) {
        const va = r * cols + c;
        const vb = va + 1;
        if (!isWall(va) || !isWall(vb)) continue;
        const ha = P[va * 3 + 1] + computeStrataDipOffset(P[va * 3], P[va * 3 + 2]);
        const hb = P[vb * 3 + 1] + computeStrataDipOffset(P[vb * 3], P[vb * 3 + 2]);
        const hLo = Math.min(ha, hb);
        const hHi = Math.max(ha, hb);
        for (const ct of contacts) {
          if (!(hLo < ct.hM && hHi >= ct.hM)) continue;
          if (!rng.chance(FALLEN_CHANCE) || count >= maxCount) continue;
          // Walk down the column from the vertex below the contact (two wall segments at most) to the first
          // gentle vertex: the bench or apron at the cliff foot (rendered mesh normals, no raycasts)
          const lo = ha < hb ? va : vb;
          const dir = lo === va ? -1 : 1;
          let seatV = -1;
          for (let k = 0, v = lo; k < 3; k++, v += dir) {
            if (!inRow(v) || !isWall(v)) break;
            if (N[v * 3 + 1] >= FALLEN_BENCH_NY) {
              seatV = v;
              break;
            }
          }
          if (seatV < 0) continue;
          // Part way toward the next vertex down when that one is gentle too (still on the mesh edge)
          const next = seatV + dir;
          const f = inRow(next) && isWall(next) && N[next * 3 + 1] >= FALLEN_BENCH_NY ? rng.range(0, 0.6) : 0;
          // A point t vertices down the column from the seat vertex (on the mesh edge), null past the wall
          const colPoint = (t: number): [number, number, number] | null => {
            const k = Math.floor(t);
            const a = seatV + k * dir;
            const b = a + dir;
            if (!inRow(a) || !isWall(a)) return null;
            const u = t - k;
            const bb = u > 0 && inRow(b) && isWall(b) ? b : a;
            if (bb === a && u > 0) return null;
            return [
              P[a * 3] + (P[bb * 3] - P[a * 3]) * u,
              P[a * 3 + 1] + (P[bb * 3 + 1] - P[a * 3 + 1]) * u,
              P[a * 3 + 2] + (P[bb * 3 + 2] - P[a * 3 + 2]) * u,
            ];
          };
          const p0 = colPoint(f) ?? colPoint(0)!;
          // Ground window: 28 m of rows either side, 12 columns either side of the seat vertex
          const reachRows = Math.ceil(28 / Math.max(0.5, rowLen));
          const cSeat = seatV - r * cols;
          gr0 = Math.max(0, r - reachRows);
          gr1 = Math.min(rows - 1, r + reachRows);
          gc0 = Math.max(0, cSeat - 12);
          gc1 = Math.min(cols - 1, cSeat + 12);
          const py = p0[1];
          const bedT = bedThicknessAt(beds, ct.hM + 0.5);
          const size = Math.max(1.2, Math.min(12, bedT * rng.range(0.3, 0.8)));
          const yaw = rng.range(0, Math.PI * 2);
          // (two draws kept so the seat stream, and every later cluster, stays where it was)
          rng.range(-0.06, 0.06);
          rng.range(-0.06, 0.06);
          // The cliff that shed it: the hard bed above the contact must stand steep, at least a block higher
          let steep = false;
          let rise = 0;
          for (let k = 0, v = lo - dir; k < 4; k++, v -= dir) {
            if (!inRow(v) || !isWall(v)) break;
            if (N[v * 3 + 1] < FALLEN_CLIFF_NY) steep = true;
            rise = Math.max(rise, P[v * 3 + 1] - py);
          }
          if (!steep || rise < Math.max(4, size)) continue;
          const fpR = size * 1.9;
          const tooClose = (x: number, z: number) => placed.some((q) => (q.x - x) ** 2 + (q.z - z) ** 2 < (q.r + fpR) ** 2);
          if (tooClose(p0[0], p0[2])) continue;
          // Main block: two long joint-bounded edges and a shorter bed-thickness edge
          const mw = size * pieceRng.range(0.9, 1.25);
          const md = size * pieceRng.range(0.7, 1.05);
          const mh = size * pieceRng.range(0.55, 0.85);
          const wobX = pieceRng.range(-0.1, 0.1);
          const wobZ = pieceRng.range(-0.1, 0.1);
          const sinkFrac = pieceRng.range(0.18, 0.32);
          // Where the seat itself is too steep or uneven, the block rolled on: the first spot further down the
          // column (up to 2.2 vertices) where it can rest
          let main: FallenBlock | null = null;
          let px = p0[0];
          let pz = p0[2];
          for (const t of [f, f + 0.35, f + 0.7, 1.0, 1.4, 1.8, 2.2]) {
            if (t > f && t - f < 0.3) continue;
            const pt = colPoint(t);
            if (!pt) break;
            main = seat(pt[0], pt[2], pt[1], mw, mh, md, yaw, wobX, wobZ, sinkFrac);
            if (main) {
              px = pt[0];
              pz = pt[2];
              break;
            }
          }
          if (!main || !clearOfTrack(main) || tooClose(px, pz)) continue;
          const gy0 = main.groundY;
          const ci = chunkFor(rowS, px, pz);
          if (ci < 0) continue;
          let waterY = -999;
          if (!path.isCircuit) {
            const dw = path.sampleExtendedDualWall(rowS);
            if (gy0 < dw.riverY + 9) waterY = dw.riverY;
          }
          main.waterY = waterY;
          // Broke from the cliff's lowest beds: within its visible height (and 30 m) above the contact
          const cliffM = Math.min(ct.capM, rise + 4, 30);
          dress(main, mh, ct.hM, cliffM, FALLEN_MAIN_SHAPES, 0.12);
          out[ci].push(main);
          // Split-off pieces, mostly downhill of the main block (they rolled further), each seated on its own ground
          const g0 = groundAt(px, pz, gy0);
          const downAng = g0 && Math.hypot(g0.nx, g0.nz) > 0.05 ? Math.atan2(g0.nz, g0.nx) : pieceRng.range(0, Math.PI * 2);
          const pieces = pieceRng.int(2, maxPieces);
          const mainR = 0.5 * Math.hypot(mw, md);
          for (let b = 0; b < pieces; b++) {
            const edge = size * pieceRng.range(0.22, 0.55);
            const w0 = edge * pieceRng.range(0.9, 1.25);
            const d0 = edge * pieceRng.range(0.7, 1.05);
            const h0 = edge * pieceRng.range(0.55, 0.85);
            // Chunky, never plank-like: the short edges lifted to FALLEN_PIECE_MIN_ASPECT x the long one
            // (after the draws, so the stream is unchanged)
            const long = Math.max(w0, d0, h0);
            const w = Math.max(w0, long * FALLEN_PIECE_MIN_ASPECT);
            const d = Math.max(d0, long * FALLEN_PIECE_MIN_ASPECT);
            const h = Math.max(h0, long * FALLEN_PIECE_MIN_ASPECT);
            const ang = downAng + pieceRng.range(-1.7, 1.7);
            const dist = mainR + 0.5 * Math.hypot(w, d) + size * pieceRng.range(0.05, 0.8);
            const piece = seat(
              px + Math.cos(ang) * dist,
              pz + Math.sin(ang) * dist,
              gy0,
              w,
              h,
              d,
              pieceRng.range(0, Math.PI * 2),
              pieceRng.range(-0.25, 0.25),
              pieceRng.range(-0.25, 0.25),
              pieceRng.range(0.2, 0.4) * FALLEN_PIECE_SINK_SCALE,
              FALLEN_PIECE_MAX_SINK
            );
            if (!piece || !clearOfTrack(piece)) continue;
            piece.waterY = waterY;
            dress(piece, h, ct.hM, cliffM, FALLEN_PIECE_SHAPES, 0.35);
            out[ci].push(piece);
          }
          placed.push({ x: px, z: pz, r: fpR });
          count++;
        }
      }
    }
  }
  return out;
}

export function buildBiomeFormations(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  worldGeo: CanyonWorldGeometry | undefined,
  theme: CanyonTheme,
  isSoftware = false,
  isMobileLite = false,
  trackClearance?: TrackClearanceIndex
): BiomeFormationsRig {
  const rootGroup = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];

  if (isSoftware) {
    return {
      group: rootGroup,
      updateVisibility() {},
      dispose() {},
    };
  }

  const recipe = BIOME_RECIPES[theme.biomeId];
  const geos = getCachedFormationGeos();
  const clearance = trackClearance ?? new TrackClearanceIndex(path);
  const rng = new SeededRandom(`${path.seed}-biome-formations-v1`);
  const stepMult = isMobileLite ? 1.85 : 1.0;

  const worldFormationFootprint = (
    arch: FormationArchetype,
    sx: number,
    sy: number,
    sz: number,
    tiltX: number,
    tiltZ: number,
    baseY: number
  ) => {
    const b = geos.bounds[arch];
    const tiltShift = Math.max(Math.abs(tiltX), Math.abs(tiltZ)) * Math.max(Math.abs(b.maxY), Math.abs(b.minY)) * sy * 1.15;
    return {
      radiusXZ: b.radiusXZ * Math.max(sx, sz) + tiltShift,
      minY: baseY + b.minY * sy,
      maxY: baseY + b.maxY * sy,
    };
  };

  const rockMat = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: false,
    isPropRock: true,
    keySuffix: 'biome-formation-v1',
  });
  disposables.push(rockMat);
  const fallenMat = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: false,
    isFallenBlock: true,
    keySuffix: 'fallen-block-v1',
  });
  disposables.push(fallenMat);

  // Crisp glossy cyan-white glacial serac ice material for Himalaya serac towers
  const seracIceMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.42,
    metalness: 0,
    envMapIntensity: 0.85,
  });
  applyCanyonAerialHaze(seracIceMat, uniforms, 'himalaya-serac-ice');
  disposables.push(seracIceMat);

  const sampleLit = (wx: number, wy: number, wz: number) =>
    worldGeo ? worldGeo.sampleMacroLighting(wx, wy, wz) : { shadowDeficit: 0.18, skyDeficit: 0.20 };

  const dummy = new THREE.Object3D();
  const maxS = path.isCircuit ? path.totalLength : path.totalLength + 340;
  const chunkCount = Math.max(4, Math.round(maxS / 150));
  const chunkSpan = maxS / chunkCount;
  const chunks: FormationChunk[] = [];

  const isTrailBusy = (s: number) => {
    const ps = path.samplePath(Math.min(path.totalLength, Math.max(0, s)), 'main');
    if (ps.onBridge || ps.wallSide === 0) return true;
    const pad = path.isCircuit ? 20 : 14;
    if (path.bridges.some((br) => Math.abs(path.wrapDelta(s, br.sStart)) < pad || Math.abs(path.wrapDelta(s, br.sEnd)) < pad || (s > br.sStart - pad && s < br.sEnd + pad))) {
      return true;
    }
    if (path.jumpCrossings.some((jc) => s > jc.sTakeoff - jc.kickerLength - 14 && s < jc.sLand + 18)) return true;
    if (path.layout.tunnels.some((t) => s > t.sStart - 14 && s < t.sEnd + 14)) return true;
    if (path.layout.camps.some((c) => s > c.sStart - 10 && s < c.sEnd + 10)) return true;
    if (path.layout.fords.some((f) => Math.abs(s - f.s) < f.halfLength + 10)) return true;
    if (path.layout.trestles.some((tr) => s > tr.sStart - 10 && s < tr.sEnd + 10)) return true;
    if (path.layout.vents.some((v) => Math.abs(s - v.s) < v.radius + 6)) return true;
    if (path.layout.barricades.some((b) => Math.abs(s - b.s) < 10)) return true;
    if (path.layout.banks.some((b) => s > b.sStart - 6 && s < b.sEnd + 6)) return true;
    if (path.forkZones.some((fz) => Math.abs(s - fz.sSplitDecision) < 18)) return true;
    return false;
  };

  const fallenBlocks = worldGeo
    ? placeFallenBlocks(path, theme, worldGeo, clearance, isMobileLite, chunkCount, chunkSpan)
    : null;

  for (let ci = 0; ci < chunkCount; ci++) {
    const sStart = ci * chunkSpan;
    const sEnd = (ci + 1) * chunkSpan;
    const chunkGroup = new THREE.Group();
    rootGroup.add(chunkGroup);

    const psA = path.samplePath(Math.min(path.totalLength, sStart), 'main').trailPos;
    const psM = path.samplePath(Math.min(path.totalLength, (sStart + sEnd) * 0.5), 'main').trailPos;
    const psB = path.samplePath(Math.min(path.totalLength, sEnd), 'main').trailPos;
    const cx = (psA.x + psM.x + psB.x) / 3;
    const cz = (psA.z + psM.z + psB.z) / 3;
    const rad =
      Math.max(
        Math.hypot(psA.x - cx, psA.z - cz),
        Math.hypot(psB.x - cx, psB.z - cz),
        Math.hypot(psM.x - cx, psM.z - cz)
      ) + 160;

    const nearMeshes: THREE.InstancedMesh[] = [];
    const farMeshes: THREE.InstancedMesh[] = [];
    const shadowCasters: THREE.InstancedMesh[] = [];

    const buckets: Record<FormationArchetype, FormationEntry[]> = {
      cliff_buttress: [],
      basalt_columns: [],
      bryce_hoodoo: [],
      hoodoo_spire: [],
      hoodoo_spire_b: [],
      navajo_fin: [],
      badland_mound: [],
      marble_rib: [],
      alpine_crag: [],
      glacial_slab: [],
      himalaya_serac: [],
      himalaya_thrust_slab: [],
    };

    const pushFormation = (
      arch: FormationArchetype,
      wx: number,
      wy: number,
      wz: number,
      sx: number,
      sy: number,
      sz: number,
      yaw: number,
      tiltX: number,
      tiltZ: number,
      waterY: number,
      groundY: number
    ) => {
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set(tiltX, yaw, tiltZ, 'YXZ');
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      const lit = sampleLit(wx, wy + sy * 0.45, wz);
      buckets[arch].push({
        matrix: dummy.matrix.clone(),
        shadowDeficit: lit.shadowDeficit,
        skyDeficit: lit.skyDeficit,
        waterY,
        groundY,
      });
    };

    // 1. Inner Cliff Wall Kitbashing (anchored deeply behind cliff toe — zero trail intrusion!)
    const lo = Math.max(18, sStart);
    const hi = Math.min(path.isCircuit ? path.totalLength - 10 : path.totalLength - 18, sEnd);
    for (let s = lo; s < hi; s += rng.range(recipe.wallSpacing[0], recipe.wallSpacing[1]) * stepMult) {
      if (isTrailBusy(s)) continue;
      const ps = path.samplePath(s, 'main');
      const wallSign = ps.wallSide === 1 ? -1 : 1; // -wallSign = toward inner cliff wall
      const arch = rng.chance(0.74) ? recipe.primaryWall : recipe.secondaryWall;
      const sx = rng.range(recipe.scaleRange.xz[0], recipe.scaleRange.xz[1]);
      const sz = sx * rng.range(0.78, 1.24);
      const sy = rng.range(recipe.scaleRange.y[0], recipe.scaleRange.y[1]);
      const tiltX = rng.range(-0.07, 0.07);
      const tiltZ = rng.range(-0.07, 0.07);
      const trueRadXZ =
        geos.bounds[arch].radiusXZ * Math.max(sx, sz) +
        Math.max(Math.abs(tiltX), Math.abs(tiltZ)) * sy * 1.15;

      // Push center safely back into the cliff wall beyond the riding shoulder using true geometry radius
      const dWall = -wallSign * (ps.halfWidth + 2.4 + trueRadXZ + rng.range(0.5, 3.2));
      const wx = ps.trailPos.x + ps.right2D.x * dWall;
      const wz = ps.trailPos.z + ps.right2D.z * dWall;
      // Also probe the trail-side edge of the formation so steep cliff faces NEVER leave an exposed underside!
      const dFront = -wallSign * (ps.halfWidth + 2.2 + Math.max(0.4, trueRadXZ * 0.25));
      const fx = ps.trailPos.x + ps.right2D.x * dFront;
      const fz = ps.trailPos.z + ps.right2D.z * dFront;

      let baseY = ps.ledgeY - 1.4;
      let centreGroundY: number | null = null;
      if (worldGeo) {
        const surf = worldGeo.sampleTerrainSurface(s, wx, ps.ledgeY + 2.0, wz, 52.0);
        if (!surf) {
          if (path.isCircuit) continue;
        } else {
          // Reject spots far below the ledge (side chasm) or extreme high vertical shelves where the base would hover
          if (surf.y < ps.ledgeY - 3.5 || surf.y > ps.ledgeY + 16.0) continue;
          const frontSurf = worldGeo.sampleTerrainSurface(s, fx, ps.ledgeY + 2.0, fz, 52.0);
          const minAnchorY = frontSurf ? Math.min(surf.y, frontSurf.y) : Math.min(surf.y, ps.ledgeY + 0.5);
          // Seat strictly at the lower of center & front cliff toe so the root skirt is 100% embedded in solid rock!
          baseY = minAnchorY - 0.6;
          centreGroundY = surf.y;
        }
      }

      const fp = worldFormationFootprint(arch, sx, sy, sz, tiltX, tiltZ, baseY);
      if (clearance.overlapsTrack(wx, wz, fp.radiusXZ, fp.minY, fp.maxY, 1.5)) continue;

      const wallYaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z) + rng.range(-0.45, 0.45);

      // A wall piece is a buttress: it reads only against rock that climbs steeply right behind it. Where the
      // centre lands on ground (not inside the cliff), the terrain 0.9 radii further into the wall must rise at
      // 50 deg or more on average and reach three quarters of the piece's height above that ground. On an open
      // slope (alpine and Himalayan grass and snow benches, a wide bench under a set-back cliff), or in front of
      // a step lower than itself, it would stand alone as a monolith. Checked after the last draw, so the rng
      // stream (and every later formation) stays put.
      if (worldGeo && centreGroundY !== null) {
        const backD = trueRadXZ * 0.9;
        const bx = wx - wallSign * ps.right2D.x * backD;
        const bz = wz - wallSign * ps.right2D.z * backD;
        const back = worldGeo.sampleTerrainSurface(s, bx, ps.ledgeY + 2.0, bz, 400.0);
        const top = baseY + geos.bounds[arch].maxY * sy;
        const rise = back ? back.y - centreGroundY : -Infinity;
        if (rise < Math.max(1.2 * backD, 0.75 * (top - centreGroundY))) continue;
      }
      pushFormation(
        arch,
        wx,
        baseY,
        wz,
        sx,
        sy,
        sz,
        wallYaw,
        tiltX,
        tiltZ,
        -999,
        baseY + sy * 0.12
      );
    }

    // 2. Opposite Canyon Wall & Mid-Bench Monumental Kitbashing (transforms the vista across the chasm!)
    const oppHi = Math.min(maxS - 20, sEnd);
    for (
      let s = Math.max(20, sStart);
      s < oppHi;
      s += rng.range(recipe.oppositeSpacing[0], recipe.oppositeSpacing[1]) * stepMult
    ) {
      const dw = path.sampleExtendedDualWall(s);
      const psMain = s <= path.totalLength ? path.samplePath(s, 'main') : null;
      const oppSide = psMain ? (psMain.wallSide === 1 ? -1 : 1) : rng.chance(0.5) ? -1 : 1;
      // Place 1-2 monumental geological formations stepped up the opposite canyon flanks
      const tiers = isMobileLite ? 1 : 2;
      for (let t = 0; t < tiers; t++) {
        const latOffset =
          dw.riverHalfWidth + (t === 0 ? rng.range(18, 48) : rng.range(54, 118));
        const wx = dw.riverCenter.x + dw.riverRight2D.x * oppSide * latOffset;
        const wz = dw.riverCenter.z + dw.riverRight2D.z * oppSide * latOffset;

        const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, wx, dw.riverY + 6.0, wz, 760.0) : null;
        // Prefer benches & sloped canyon shoulders (ny > 0.42) so monumental formations sit grounded, not glued sideways onto sheer walls
        if (!surf || surf.y < dw.riverY + 2.0 || surf.ny < 0.42) continue;
        const groundY = surf.y;

        const arch = t === 0 ? recipe.gorgeFlank : rng.chance(0.65) ? recipe.primaryWall : recipe.secondaryWall;
        const multXZ = t === 0 ? rng.range(1.25, 1.85) : rng.range(1.65, 2.50);
        const multY = t === 0 ? rng.range(1.05, 1.50) : rng.range(1.30, 1.85);
        const sx = rng.range(recipe.scaleRange.xz[0], recipe.scaleRange.xz[1]) * multXZ;
        const sz = sx * rng.range(0.78, 1.22);
        const sy = rng.range(recipe.scaleRange.y[0], recipe.scaleRange.y[1]) * multY;
        const yaw = rng.range(0, Math.PI * 2);
        const tiltX = rng.range(-0.08, 0.08);
        const tiltZ = rng.range(-0.08, 0.08);

        // Probe downhill edge toward the river and seat baseY cleanly below it so zero underside ever hovers!
        const downX = wx - dw.riverRight2D.x * oppSide * (Math.max(sx, sz) * 0.72);
        const downZ = wz - dw.riverRight2D.z * oppSide * (Math.max(sx, sz) * 0.72);
        const downSurf = worldGeo ? worldGeo.sampleTerrainSurface(s, downX, dw.riverY + 6.0, downZ, 760.0) : null;
        let anchorY = downSurf ? Math.min(groundY, downSurf.y) : groundY - sy * 0.18;
        if (worldGeo) {
          // The bench can end in a drop on any side (side gullies, spur noses), not just toward the river: ring the
          // footprint and skip spots where the ground falls away below the bench's own slope (an edge the base
          // would hang over); ordinary slopes only sink the block, as the downhill probe does.
          const ringR = geos.bounds[arch].radiusXZ * Math.max(sx, sz) * 0.85;
          const slopeX = -surf.nx / surf.ny;
          const slopeZ = -surf.nz / surf.ny;
          let lowY = anchorY;
          let overDrop = false;
          for (let k = 0; k < 6 && !overDrop; k++) {
            const a = yaw + (k * Math.PI) / 3;
            const ox = Math.cos(a) * ringR;
            const oz = Math.sin(a) * ringR;
            const ring = worldGeo.sampleTerrainSurface(s, wx + ox, dw.riverY + 6.0, wz + oz, 760.0);
            const planeY = groundY + slopeX * ox + slopeZ * oz;
            if (!ring || ring.y < planeY - Math.max(3.0, sy * 0.3)) overDrop = true;
            else lowY = Math.min(lowY, ring.y);
          }
          // Over a drop, or sunk so far the block would show as a stub
          if (overDrop || groundY - lowY > sy * 0.4) continue;
          anchorY = lowY;
        }
        const baseY = anchorY - 1.2;

        // Keep strictly clear of EVERY playable track segment (main, alt Y-fork, bends, bridges & circuits!)
        const fp = worldFormationFootprint(arch, sx, sy, sz, tiltX, tiltZ, baseY);
        if (clearance.overlapsTrack(wx, wz, fp.radiusXZ, fp.minY, fp.maxY, 2.5)) continue;

        pushFormation(
          arch,
          wx,
          baseY,
          wz,
          sx,
          sy,
          sz,
          yaw,
          tiltX,
          tiltZ,
          groundY < dw.riverY + 9 ? dw.riverY : -999,
          groundY
        );
      }
    }

    // 2a. Bryce: rows of free-standing hoodoos on the benches and along the rims, as fins that have worn through.
    // Its own random stream, so no other formation moves.
    if (theme.biomeId === 'bryce' && worldGeo) {
      const hRng = new SeededRandom(`${path.seed}-hoodoo-rows-${ci}`);
      for (let s = Math.max(20, sStart); s < Math.min(maxS - 20, sEnd); s += hRng.range(15, 27) * stepMult) {
        const dw = path.sampleExtendedDualWall(s);
        const r2 = dw.riverRight2D;
        for (const side of [-1, 1]) {
          // Look across the wall for ground flat enough to stand on
          for (let attempt = 0; attempt < 6; attempt++) {
            const lat = side * (dw.riverHalfWidth + hRng.range(22, 270));
            const x0 = dw.riverCenter.x + r2.x * lat;
            const z0 = dw.riverCenter.z + r2.z * lat;
            const at = worldGeo.sampleTerrainSurface(s, x0, dw.riverY + 6.0, z0, 760.0);
            if (!at || at.ny < 0.6 || at.y < dw.riverY + 14) continue;
            // Fins point out from the wall: the row runs downhill, tallest at the back
            const n = hRng.int(3, 6);
            const lean = hRng.range(-0.5, 0.5);
            const dx = -side * (r2.x - r2.z * lean);
            const dz = -side * (r2.z + r2.x * lean);
            const tall = hRng.range(24, 46);
            let d = 0;
            for (let i = 0; i < n; i++) {
              const sx = tall * hRng.range(0.24, 0.34);
              const sz = sx * hRng.range(0.8, 1.25);
              const sy = tall * (1 - i * 0.11) * hRng.range(0.78, 1.12);
              const yaw = hRng.range(0, Math.PI * 2);
              const tiltX = hRng.range(-0.04, 0.04);
              const tiltZ = hRng.range(-0.04, 0.04);
              const wx = x0 + dx * d + hRng.range(-1.2, 1.2);
              const wz = z0 + dz * d + hRng.range(-1.2, 1.2);
              d += sx * hRng.range(0.75, 1.2);
              const g = worldGeo.sampleTerrainSurface(s, wx, dw.riverY + 6.0, wz, 760.0);
              if (!g || g.ny < 0.55) continue;
              let low = g.y;
              for (let k = 0; k < 4; k++) {
                const a = (k * Math.PI) / 2 + yaw;
                const e = worldGeo.sampleTerrainSurface(s, wx + Math.cos(a) * sx * 0.5, dw.riverY + 6.0, wz + Math.sin(a) * sz * 0.5, 760.0);
                low = Math.min(low, e ? e.y : -Infinity);
              }
              if (g.y - low > sy * 0.3) continue;
              const baseY = low + sy * 0.02;
              const shape: FormationArchetype = hRng.chance(0.5) ? 'hoodoo_spire' : 'hoodoo_spire_b';
              const fp = worldFormationFootprint(shape, sx, sy, sz, tiltX, tiltZ, baseY);
              if (clearance.overlapsTrack(wx, wz, fp.radiusXZ, fp.minY, fp.maxY, 4.0)) continue;
              pushFormation(shape, wx, baseY, wz, sx, sy, sz, yaw, tiltX, tiltZ, -999, g.y);
            }
            break;
          }
        }
      }
    }

    // 2b. Fallen block clusters at the foot of hard cliffs (placed up front: see placeFallenBlocks)
    // (their own buckets: one InstancedMesh per shape, drawn with the fallen-block material)
    const fallenBuckets: { entry: FormationEntry; fb: FallenBlock }[][] = FALLEN_SHAPE_KINDS.map(() => []);
    if (fallenBlocks) {
      for (const fb of fallenBlocks[ci]) {
        dummy.position.set(fb.x, fb.y, fb.z);
        dummy.rotation.set(fb.tiltX, fb.yaw, fb.tiltZ, 'YXZ');
        dummy.scale.set(fb.sx, fb.sy, fb.sz);
        dummy.updateMatrix();
        const lit = sampleLit(fb.x, fb.y + fb.sy * 0.45, fb.z);
        fallenBuckets[fb.variant].push({
          entry: {
            matrix: dummy.matrix.clone(),
            shadowDeficit: lit.shadowDeficit,
            skyDeficit: lit.skyDeficit,
            waterY: fb.waterY,
            groundY: fb.groundY,
          },
          fb,
        });
      }
    }

    // 3. Riverbank Signature Formations (basalt palisades, marble ribs, hoodoo bases, alpine granite & Himalayan glacial seracs)
    if (
      !isMobileLite &&
      (theme.biomeId === 'black_gorge' ||
        theme.biomeId === 'marble' ||
        theme.biomeId === 'bryce' ||
        theme.biomeId === 'alpine_gorge' ||
        theme.biomeId === 'himalaya')
    ) {
      for (let s = Math.max(24, sStart); s < Math.min(maxS - 24, sEnd); s += rng.range(26, 44)) {
        const dw = path.sampleExtendedDualWall(s);
        const side = rng.chance(0.5) ? -1 : 1;
        const bankDist = dw.riverHalfWidth + rng.range(5.5, 14.0);
        const wx = dw.riverCenter.x + dw.riverRight2D.x * side * bankDist;
        const wz = dw.riverCenter.z + dw.riverRight2D.z * side * bankDist;
        const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, wx, dw.riverY + 4.0, wz, 28.0) : null;
        const groundY = surf ? surf.y : dw.riverY + 0.5;
        if (worldGeo && !surf) continue;
        if (groundY > dw.riverY + 12.0) continue;
        const sx = rng.range(2.6, 4.8);
        const sz = sx * rng.range(0.8, 1.2);
        const sy = rng.range(6.5, 14.5);
        const yaw = rng.range(0, Math.PI * 2);
        const tiltX = rng.range(-0.06, 0.06);
        const tiltZ = rng.range(-0.06, 0.06);
        const baseY = groundY - sy * 0.16;

        const fp = worldFormationFootprint(recipe.gorgeFlank, sx, sy, sz, tiltX, tiltZ, baseY);
        if (clearance.overlapsTrack(wx, wz, fp.radiusXZ, fp.minY, fp.maxY, 2.2)) continue;

        pushFormation(
          recipe.gorgeFlank,
          wx,
          baseY,
          wz,
          sx,
          sy,
          sz,
          yaw,
          tiltX,
          tiltZ,
          dw.riverY,
          groundY
        );
      }
    }

    // Assemble InstancedMeshes (Near + Far LOD) for each populated archetype in this chunk
    for (const arch of ALL_ARCHETYPES) {
      const entries = buckets[arch];
      if (entries.length === 0) continue;

      const metaArr = new Float32Array(entries.length * 4);
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        metaArr[i * 4] = e.shadowDeficit;
        metaArr[i * 4 + 1] = e.skyDeficit;
        metaArr[i * 4 + 2] = e.waterY;
        metaArr[i * 4 + 3] = e.groundY;
      }
      const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);

      const makeInst = (baseGeo: THREE.BufferGeometry, isNear: boolean): THREE.InstancedMesh => {
        const instGeo = new THREE.BufferGeometry();
        instGeo.setAttribute('position', baseGeo.attributes.position);
        instGeo.setAttribute('normal', baseGeo.attributes.normal);
        instGeo.setAttribute('aVertexAO', baseGeo.attributes.aVertexAO);
        if (baseGeo.attributes.color) instGeo.setAttribute('color', baseGeo.attributes.color);
        if (baseGeo.index) instGeo.setIndex(baseGeo.index);
        instGeo.setAttribute('aInstGeoMeta', metaAttr);
        disposables.push(instGeo);

        const matForArch = arch === 'himalaya_serac' ? seracIceMat : rockMat;
        const inst = new THREE.InstancedMesh(instGeo, matForArch, entries.length);
        inst.castShadow = isNear;
        inst.receiveShadow = true;
        for (let i = 0; i < entries.length; i++) inst.setMatrixAt(i, entries[i].matrix);
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        if (!isNear) inst.visible = false;
        inst.userData.formationArch = arch;
        return inst;
      };

      const nearInst = makeInst(geos.near[arch], true);
      const farInst = makeInst(geos.far[arch], false);
      farInst.instanceMatrix = nearInst.instanceMatrix;
      farInst.boundingSphere = nearInst.boundingSphere;
      chunkGroup.add(nearInst, farInst);
      nearMeshes.push(nearInst);
      farMeshes.push(farInst);
      shadowCasters.push(nearInst);
    }

    // Fallen blocks: per shape, with aFallenSrc (source strata metres, bed tilt) for the fallen-block material
    const fallenGeos = getCachedFallenGeos();
    for (let vi = 0; vi < fallenBuckets.length; vi++) {
      const list = fallenBuckets[vi];
      if (list.length === 0) continue;
      const metaArr = new Float32Array(list.length * 4);
      const srcArr = new Float32Array(list.length * 4);
      for (let i = 0; i < list.length; i++) {
        const { entry: e, fb } = list[i];
        metaArr.set([e.shadowDeficit, e.skyDeficit, e.waterY, e.groundY], i * 4);
        srcArr.set([fb.srcH, fb.bedX, fb.bedZ, 0], i * 4);
      }
      const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);
      const srcAttr = new THREE.InstancedBufferAttribute(srcArr, 4);
      const makeFallen = (baseGeo: THREE.BufferGeometry, isNear: boolean): THREE.InstancedMesh => {
        const instGeo = new THREE.BufferGeometry();
        instGeo.setAttribute('position', baseGeo.attributes.position);
        instGeo.setAttribute('normal', baseGeo.attributes.normal);
        instGeo.setAttribute('aVertexAO', baseGeo.attributes.aVertexAO);
        instGeo.setIndex(baseGeo.index);
        instGeo.setAttribute('aInstGeoMeta', metaAttr);
        instGeo.setAttribute('aFallenSrc', srcAttr);
        disposables.push(instGeo);
        const inst = new THREE.InstancedMesh(instGeo, fallenMat, list.length);
        inst.castShadow = isNear;
        inst.receiveShadow = true;
        for (let i = 0; i < list.length; i++) inst.setMatrixAt(i, list[i].entry.matrix);
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        if (!isNear) inst.visible = false;
        inst.userData.formationArch = 'fallen_blocks';
        inst.userData.fallenShape = FALLEN_SHAPE_KINDS[vi];
        return inst;
      };
      const nearInst = makeFallen(fallenGeos.near[vi], true);
      const farInst = makeFallen(fallenGeos.far[vi], false);
      farInst.instanceMatrix = nearInst.instanceMatrix;
      farInst.boundingSphere = nearInst.boundingSphere;
      chunkGroup.add(nearInst, farInst);
      nearMeshes.push(nearInst);
      farMeshes.push(farInst);
      shadowCasters.push(nearInst);
    }

    chunks.push({
      sStart,
      sEnd,
      cx,
      cz,
      radius: rad,
      group: chunkGroup,
      nearMeshes,
      farMeshes,
      shadowCasters,
      inShadow: true,
      isNearLod: true,
    });
  }

  // 4. Grand Monumental Natural Sandstone Arches spanning open river bends (Vermilion, Bryce, Kaibab — non-circuit)
  if (recipe.hasChasmArch && !path.isCircuit && !isMobileLite) {
    const archFracs = theme.biomeId === 'vermilion' ? [0.34, 0.72] : [0.56];
    for (let ai = 0; ai < archFracs.length; ai++) {
      const sArch = path.totalLength * archFracs[ai];
      if (path.bridges.some((b) => Math.abs((b.sStart + b.sEnd) * 0.5 - sArch) < 90)) continue;
      const dw = path.sampleExtendedDualWall(sArch);
      const ps = path.samplePath(sArch, 'main');
      // Only place when the trail rides high enough above the river (or span strictly across the river chasm below/ahead)
      const span = Math.max(36, dw.riverHalfWidth * 2.55 + 14);
      const archH = Math.min(34, Math.max(20, span * 0.56));
      // Ensure arch apex never intrudes into the riding trail (either clear below or high overhead >= 15m)
      const footY = dw.riverY - 1.5;
      const apexY = footY + archH;
      if (Math.abs(apexY - ps.ledgeY) < 12.0 && ps.ledgeY < apexY + 8.0) continue;

      // Verify neither piers nor span of the arch overlap main OR alt tracks!
      const archYaw = Math.atan2(-dw.riverRight2D.z, dw.riverRight2D.x);
      const cosA = Math.cos(archYaw);
      const sinA = Math.sin(archYaw);
      let archHitsTrack = false;
      for (let k = 0; k <= 10; k++) {
        const u = (k / 10) * 2 - 1;
        const lx = u * (span * 0.5);
        const ly = Math.pow(Math.max(0, 1 - u * u), 0.78) * archH - 4.0;
        const lz = Math.sin(u * Math.PI) * span * 0.05;
        const footFlare = 1.0 + Math.pow(Math.abs(u), 2.4) * 1.45;
        const rCross = (2.8 + 1.4 * Math.abs(u)) * footFlare * 1.25;
        const wx = dw.riverCenter.x + lx * cosA + lz * sinA;
        const wz = dw.riverCenter.z - lx * sinA + lz * cosA;
        const wy = footY + ly;
        if (clearance.overlapsTrack(wx, wz, rCross, wy - rCross, wy + rCross, 2.5)) {
          archHitsTrack = true;
          break;
        }
      }
      if (archHitsTrack) continue;

      const archGeo = buildNaturalArchGeo(span, archH, 800 + ai * 97);
      const vCnt = archGeo.attributes.position.count;
      const lit = sampleLit(dw.riverCenter.x, footY + archH * 0.7, dw.riverCenter.z);
      // Supply aInstGeoMeta as a regular per-vertex attribute for non-instanced prop rock material compatibility
      const metaArr = new Float32Array(vCnt * 4);
      for (let v = 0; v < vCnt; v++) {
        metaArr[v * 4] = lit.shadowDeficit;
        metaArr[v * 4 + 1] = lit.skyDeficit;
        metaArr[v * 4 + 2] = dw.riverY;
        metaArr[v * 4 + 3] = footY + 1.5;
      }
      archGeo.setAttribute('aInstGeoMeta', new THREE.BufferAttribute(metaArr, 4));
      disposables.push(archGeo);

      const archMesh = new THREE.Mesh(archGeo, rockMat);
      archMesh.position.set(dw.riverCenter.x, footY, dw.riverCenter.z);
      // Orient span across the river along riverRight2D
      archMesh.rotation.y = Math.atan2(-dw.riverRight2D.z, dw.riverRight2D.x);
      archMesh.castShadow = true;
      archMesh.receiveShadow = true;
      rootGroup.add(archMesh);
    }
  }

  // 5. Hero Sightline Landmark ("Weenie"): biome-authentic overlook monument
  // (Alpine Cable-Car Pylon / Mountain Refuge, Himalayan Tibetan Chorten Stupa, or Frontier Mining Headframe)
  if (!path.isCircuit && !isMobileLite) {
    const landmarkS = path.totalLength * 0.42;
    const dw = path.sampleExtendedDualWall(landmarkS);
    const ps = path.samplePath(landmarkS, 'main');
    const oppSide = ps.wallSide === 1 ? -1 : 1;
    const spurDist = dw.riverHalfWidth + 46;
    const lx = dw.riverCenter.x + dw.riverRight2D.x * oppSide * spurDist;
    const lz = dw.riverCenter.z + dw.riverRight2D.z * oppSide * spurDist;
    const surf = worldGeo ? worldGeo.sampleTerrainSurface(landmarkS, lx, dw.riverY + 6.0, lz, 760.0) : null;
    if (surf && surf.y > dw.riverY + 24.0 && Math.hypot(lx - ps.trailPos.x, lz - ps.trailPos.z) > ps.halfWidth + 24) {
      const towerGroup = new THREE.Group();
      towerGroup.position.set(lx, surf.y - 0.5, lz);
      towerGroup.rotation.y = Math.atan2(-dw.riverRight2D.z * oppSide, dw.riverRight2D.x * oppSide) + Math.PI;

      if (theme.biomeId === 'alpine_gorge') {
        const { stoneGeo, steelGeo, roofGeo } = buildAlpineCablePylonGeo();
        const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a4, roughness: 0.90 });
        const steelMat = new THREE.MeshStandardMaterial({ color: 0x424a52, roughness: 0.52, metalness: 0.72 });
        const roofMat = new THREE.MeshStandardMaterial({ color: 0x8e2e24, roughness: 0.78 });
        applyCanyonAerialHaze(stoneMat, uniforms, 'landmark-alpine-stone');
        applyCanyonAerialHaze(steelMat, uniforms, 'landmark-alpine-steel');
        applyCanyonAerialHaze(roofMat, uniforms, 'landmark-alpine-roof');
        disposables.push(stoneGeo, steelGeo, roofGeo, stoneMat, steelMat, roofMat);
        for (const [geo, mat] of [
          [stoneGeo, stoneMat],
          [steelGeo, steelMat],
          [roofGeo, roofMat],
        ] as const) {
          const m = new THREE.Mesh(geo, mat);
          m.castShadow = true;
          m.receiveShadow = true;
          towerGroup.add(m);
        }
      } else if (theme.biomeId === 'himalaya') {
        const { whiteGeo, goldGeo, crimsonGeo } = buildHimalayaChortenGeo();
        const whiteMat = new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.86 });
        const goldMat = new THREE.MeshStandardMaterial({ color: 0xdca832, roughness: 0.32, metalness: 0.82 });
        const crimsonMat = new THREE.MeshStandardMaterial({ color: 0x8c1e1a, roughness: 0.82 });
        applyCanyonAerialHaze(whiteMat, uniforms, 'landmark-chorten-white');
        applyCanyonAerialHaze(goldMat, uniforms, 'landmark-chorten-gold');
        applyCanyonAerialHaze(crimsonMat, uniforms, 'landmark-chorten-crimson');
        disposables.push(whiteGeo, goldGeo, crimsonGeo, whiteMat, goldMat, crimsonMat);
        for (const [geo, mat] of [
          [whiteGeo, whiteMat],
          [goldGeo, goldMat],
          [crimsonGeo, crimsonMat],
        ] as const) {
          const m = new THREE.Mesh(geo, mat);
          m.castShadow = true;
          m.receiveShadow = true;
          towerGroup.add(m);
        }
      } else {
        const { woodGeo, ironGeo } = buildMiningHeadframeGeo();
        const headWoodMat = new THREE.MeshStandardMaterial({
          map: uniforms.planks.map,
          normalMap: uniforms.planks.normalMap,
          color: 0x7b5638,
          roughness: 0.92,
        });
        applyCanyonAerialHaze(headWoodMat, uniforms, 'landmark-headframe-wood');
        const headIronMat = new THREE.MeshStandardMaterial({
          color: 0x382820,
          roughness: 0.62,
          metalness: 0.72,
        });
        applyCanyonAerialHaze(headIronMat, uniforms, 'landmark-headframe-iron');
        disposables.push(woodGeo, ironGeo, headWoodMat, headIronMat);

        const woodMesh = new THREE.Mesh(woodGeo, headWoodMat);
        const ironMesh = new THREE.Mesh(ironGeo, headIronMat);
        woodMesh.castShadow = true;
        woodMesh.receiveShadow = true;
        ironMesh.castShadow = true;
        ironMesh.receiveShadow = true;
        towerGroup.add(woodMesh, ironMesh);
      }
      rootGroup.add(towerGroup);
    }
  }

  // 6. Signature Regional Roadside & Valley Architecture (makes Alpine vs Himalaya unmistakable every 100m!)
  if (!isMobileLite) {
    if (theme.biomeId === 'alpine_gorge') {
      // Scattered Swiss/Dolomites Alpine Wooden Chalets & Mountain Pasture Huts perched across green meadow benches
      const { stoneGeo, timberGeo, roofGeo } = buildAlpineChaletGeo();
      const chStoneMat = new THREE.MeshStandardMaterial({ color: 0xdedbd4, roughness: 0.90 });
      const chTimberMat = new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.88 });
      const chRoofMat = new THREE.MeshStandardMaterial({ color: 0x6e2b24, roughness: 0.82 });
      applyCanyonAerialHaze(chStoneMat, uniforms, 'alpine-chalet-stone');
      applyCanyonAerialHaze(chTimberMat, uniforms, 'alpine-chalet-timber');
      applyCanyonAerialHaze(chRoofMat, uniforms, 'alpine-chalet-roof');
      disposables.push(stoneGeo, timberGeo, roofGeo, chStoneMat, chTimberMat, chRoofMat);

      const chaletMatrices: THREE.Matrix4[] = [];
      for (let s = 110; s < path.totalLength - 120; s += rng.range(165, 250)) {
        const dw = path.sampleExtendedDualWall(s);
        const ps = path.samplePath(s, 'main');
        const oppSide = ps.wallSide === 1 ? -1 : 1;
        const lat = dw.riverHalfWidth + rng.range(24, 145);
        const cx = dw.riverCenter.x + dw.riverRight2D.x * oppSide * lat;
        const cz = dw.riverCenter.z + dw.riverRight2D.z * oppSide * lat;
        const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, cx, dw.riverY + 4.0, cz, 760.0) : null;
        if (!surf || surf.ny < 0.64 || surf.y < dw.riverY + 3.0 || surf.y > 575) continue;
        if (clearance.overlapsTrack(cx, cz, 9.5, surf.y - 3, surf.y + 9, 4.0)) continue;
        const sc = rng.range(0.85, 1.35);
        dummy.position.set(cx, surf.y - 0.6, cz);
        dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        chaletMatrices.push(dummy.matrix.clone());
      }
      if (chaletMatrices.length > 0) {
        for (const [geo, mat] of [
          [stoneGeo, chStoneMat],
          [timberGeo, chTimberMat],
          [roofGeo, chRoofMat],
        ] as const) {
          const inst = new THREE.InstancedMesh(geo, mat, chaletMatrices.length);
          inst.castShadow = true;
          inst.receiveShadow = true;
          for (let i = 0; i < chaletMatrices.length; i++) inst.setMatrixAt(i, chaletMatrices[i]);
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          rootGroup.add(inst);
        }
      }
    } else if (theme.biomeId === 'himalaya') {
      // Iconic Himalayan Roadside Stone Mani Cairns & Fluttering 5-Color Tibetan Prayer-Flag Masts along the mountain pass!
      const cairnGeo = new THREE.CylinderGeometry(0.45, 0.95, 1.25, 7);
      cairnGeo.translate(0, 0.45, 0);
      const mastGeo = new THREE.CylinderGeometry(0.055, 0.085, 6.2, 6);
      mastGeo.translate(0, 3.1, 0);
      const flagPlaneGeo = new THREE.PlaneGeometry(0.42, 0.56);
      const cairnMat = new THREE.MeshStandardMaterial({ color: 0xd8dfe6, roughness: 0.92 });
      const mastMat = new THREE.MeshStandardMaterial({ color: 0x564638, roughness: 0.92 });
      const flagMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.84,
        side: THREE.DoubleSide,
      });
      applyCanyonAerialHaze(cairnMat, uniforms, 'himalaya-mani-cairn');
      applyCanyonAerialHaze(mastMat, uniforms, 'himalaya-flag-mast');
      applyCanyonAerialHaze(flagMat, uniforms, 'himalaya-road-flag');
      disposables.push(cairnGeo, mastGeo, flagPlaneGeo, cairnMat, mastMat, flagMat);

      const cairnMats: THREE.Matrix4[] = [];
      const flagItems: { matrix: THREE.Matrix4; color: number }[] = [];
      const lungta = [0x1c5ec8, 0xf2f4f8, 0xcc2c24, 0x228444, 0xe8b422];
      const tmpCol = new THREE.Color();

      for (let s = 48; s < path.totalLength - 60; s += rng.range(72, 122)) {
        if (isTrailBusy(s)) continue;
        const ps = path.samplePath(s, 'main');
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const onOuterEdge = rng.chance(0.52);
        const dSide = onOuterEdge
          ? wallSign * (ps.halfWidth + 0.55)
          : -wallSign * (ps.halfWidth + 1.55);
        const px = ps.trailPos.x + ps.right2D.x * dSide;
        const pz = ps.trailPos.z + ps.right2D.z * dSide;
        const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, px, ps.ledgeY + 1.5, pz, 8.0) : null;
        if (!surf || surf.y < ps.ledgeY - 1.5 || surf.y > ps.ledgeY + 3.2) continue;
        if (clearance.overlapsTrack(px, pz, 0.65, surf.y - 0.5, surf.y + 6.5, 0.35)) continue;

        const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z) + rng.range(-0.4, 0.4);
        dummy.position.set(px, surf.y - 0.15, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.setScalar(rng.range(0.88, 1.18));
        dummy.updateMatrix();
        cairnMats.push(dummy.matrix.clone());

        // Stream 5 fluttering Tibetan Lungta flags diagonally off the mast!
        for (let f = 0; f < 5; f++) {
          const t = (f + 1) / 5;
          const fx = px + Math.cos(yaw) * (t * 2.1);
          const fz = pz - Math.sin(yaw) * (t * 2.1);
          const fy = surf.y + 5.7 - t * 1.4;
          dummy.position.set(fx, fy, fz);
          dummy.rotation.set(0.18, yaw, 0);
          dummy.scale.setScalar(1.0);
          dummy.updateMatrix();
          flagItems.push({ matrix: dummy.matrix.clone(), color: lungta[f] });
        }
      }

      if (cairnMats.length > 0) {
        const cInst = new THREE.InstancedMesh(cairnGeo, cairnMat, cairnMats.length);
        const mInst = new THREE.InstancedMesh(mastGeo, mastMat, cairnMats.length);
        cInst.castShadow = true;
        mInst.castShadow = true;
        for (let i = 0; i < cairnMats.length; i++) {
          cInst.setMatrixAt(i, cairnMats[i]);
          mInst.setMatrixAt(i, cairnMats[i]);
        }
        cInst.instanceMatrix.needsUpdate = true;
        mInst.instanceMatrix.needsUpdate = true;
        rootGroup.add(cInst, mInst);
      }
      if (flagItems.length > 0) {
        const fInst = new THREE.InstancedMesh(flagPlaneGeo, flagMat, flagItems.length);
        for (let i = 0; i < flagItems.length; i++) {
          fInst.setMatrixAt(i, flagItems[i].matrix);
          tmpCol.setHex(flagItems[i].color);
          fInst.setColorAt(i, tmpCol);
        }
        fInst.instanceMatrix.needsUpdate = true;
        if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
        rootGroup.add(fInst);
      }
    }
  }

  return {
    group: rootGroup,
    updateVisibility(playerS: number, playerPos?: THREE.Vector3) {
      const spatial = path.isCircuit && playerPos !== undefined;
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        let visible: boolean;
        let wantNear: boolean;
        let wantShadow: boolean;
        if (spatial) {
          const dist = Math.hypot(ch.cx - playerPos.x, ch.cz - playerPos.z) - ch.radius;
          visible = dist < 960;
          wantNear = dist < 340;
          wantShadow = visible && dist < 130;
        } else {
          visible = ch.sEnd >= playerS - 180 && ch.sStart <= playerS + 920;
          wantNear = ch.sEnd >= playerS - 120 && ch.sStart <= playerS + 340;
          wantShadow = visible && ch.sEnd >= playerS - 80 && ch.sStart <= playerS + 120;
        }
        ch.group.visible = visible;
        if (visible && wantNear !== ch.isNearLod) {
          ch.isNearLod = wantNear;
          for (let j = 0; j < ch.nearMeshes.length; j++) ch.nearMeshes[j].visible = wantNear;
          for (let j = 0; j < ch.farMeshes.length; j++) ch.farMeshes[j].visible = !wantNear;
        }
        if (wantShadow !== ch.inShadow) {
          ch.inShadow = wantShadow;
          for (let j = 0; j < ch.shadowCasters.length; j++) ch.shadowCasters[j].castShadow = wantShadow;
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
