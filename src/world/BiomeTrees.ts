import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonBiomeId, CanyonTheme } from './CanyonTheme';
import type { CanyonPath } from './CanyonPath';
import type { CanyonWorldGeometry } from './CanyonGenerator';
import {
  applyCanyonFoliageShader,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';
import {
  computeGeoLocalBounds,
  GeoLocalBounds,
  TrackClearanceIndex,
} from './TrackClearance';

export interface BiomeTreesRig {
  group: THREE.Group;
  updateVisibility: (playerS: number, playerPos?: THREE.Vector3) => void;
  dispose: () => void;
}

interface TreeInstanceEntry {
  matrix: THREE.Matrix4;
  shadowDeficit: number;
  skyDeficit: number;
}

interface TreeChunk {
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

type TreeFoliageStyle =
  | 'juniper_pine'
  | 'ponderosa_pine'
  | 'cottonwood'
  | 'alpine_spruce'
  | 'alpine_larch'
  | 'himalaya_cedar';

interface TreeFoliageTextures {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
}

const cachedTreeTex = new Map<TreeFoliageStyle, TreeFoliageTextures>();

/**
 * Generates crisp 256x256 alpha-cutout botanical bough diffuse + normal maps for hero canyon trees.
 */
function getCachedTreeFoliageTextures(style: TreeFoliageStyle): TreeFoliageTextures {
  const existing = cachedTreeTex.get(style);
  if (existing) return existing;

  const size = 256;
  const total = size * size;
  const rgba = new Uint8Array(total * 4);
  const height = new Float32Array(total);
  const alphaF = new Float32Array(total);
  const rng = new SeededRandom(`tree-bough-${style}-v2`);

  const paintPx = (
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
    if (h >= height[idx] - 0.04 || alphaF[idx] < 0.18) {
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

  const drawTwig = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number,
    col: [number, number, number],
    hBase: number
  ) => {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(4, Math.ceil(dist * 1.4));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = x0 + (x1 - x0) * t;
      const cy = y0 + (y1 - y0) * t;
      const rad = r0 + (r1 - r0) * t;
      const rc = Math.ceil(rad + 1.2);
      for (let py = Math.floor(cy) - rc; py <= Math.floor(cy) + rc; py++) {
        for (let px = Math.floor(cx) - rc; px <= Math.floor(cx) + rc; px++) {
          const d = Math.hypot(px - cx, py - cy);
          if (d > rad + 0.8) continue;
          const cov = Math.max(0, Math.min(1, (rad + 0.6 - d) / 1.1));
          const shade = 0.72 + 0.32 * (1 - d / Math.max(0.5, rad));
          paintPx(px, py, col[0] * shade, col[1] * shade, col[2] * shade, cov, hBase + cov * 0.25);
        }
      }
    }
  };

  const drawFoliageStamp = (
    cx: number,
    cy: number,
    ang: number,
    len: number,
    wid: number,
    c0: [number, number, number],
    c1: [number, number, number],
    hBase: number,
    needleMode: boolean
  ) => {
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const bound = Math.ceil(Math.max(len, wid) * 1.25 + 2);
    for (let py = Math.floor(cy) - bound; py <= Math.floor(cy) + bound; py++) {
      for (let px = Math.floor(cx) - bound; px <= Math.floor(cx) + bound; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const along = dx * cosA + dy * sinA;
        const across = -dx * sinA + dy * cosA;
        const u = along / len;
        if (u < -0.08 || u > 1.08) continue;
        const taper = Math.sin(Math.max(0, Math.min(1, u)) * Math.PI);
        const edge = needleMode
          ? 0.80 + 0.24 * Math.sin(u * Math.PI * 6.0)
          : 0.90 + 0.14 * Math.sin(u * Math.PI * 3.0);
        const halfW = wid * Math.pow(Math.max(0.001, taper), needleMode ? 0.62 : 0.78) * edge;
        const dn = Math.abs(across) / Math.max(0.45, halfW);
        if (dn > 1.15) continue;
        const cov = Math.max(0, Math.min(1, (1.08 - dn) * 2.8));
        const rib = 1.0 - Math.min(1, dn * 0.6);
        const cr = (c0[0] + (c1[0] - c0[0]) * u) * (0.80 + 0.26 * rib);
        const cg = (c0[1] + (c1[1] - c0[1]) * u) * (0.80 + 0.26 * rib);
        const cb = (c0[2] + (c1[2] - c0[2]) * u) * (0.80 + 0.26 * rib);
        paintPx(px, py, cr, cg, cb, cov, hBase + rib * 0.34 + u * 0.14);
      }
    }
  };

  const barkCol: [number, number, number] =
    style === 'cottonwood'
      ? [116, 108, 92]
      : style === 'ponderosa_pine' || style === 'alpine_larch'
        ? [92, 62, 46]
        : style === 'alpine_spruce'
          ? [68, 52, 42]
          : style === 'himalaya_cedar'
            ? [76, 74, 72]
            : [88, 76, 64];
  const nodes: { x: number; y: number; ang: number }[] = [];

  // Main woody bough stem rising from bottom center
  drawTwig(size * 0.5, size * 0.03, size * 0.5 + rng.range(-8, 8), size * 0.62, 4.5, 1.8, barkCol, 0.24);

  const subCount = style === 'cottonwood' ? 8 : 9;
  for (let b = 0; b < subCount; b++) {
    const t = 0.18 + (b / Math.max(1, subCount - 1)) * 0.76;
    const sx = size * 0.5;
    const sy = size * (0.04 + t * 0.58);
    const side = b % 2 === 0 ? -1 : 1;
    const ang = Math.PI * 0.5 + side * rng.range(0.32, 1.12) * (1.08 - t * 0.32);
    const len = size * rng.range(0.24, 0.44) * (1.08 - t * 0.26);
    const ex = Math.max(16, Math.min(size - 16, sx + Math.cos(ang) * len));
    const ey = Math.max(20, Math.min(size - 14, sy + Math.sin(ang) * len));
    drawTwig(sx, sy, ex, ey, 2.3 * (1 - t * 0.3), 0.9, barkCol, 0.26);
    for (let k = 1; k <= 5; k++) {
      const kt = k / 5;
      nodes.push({
        x: sx + (ex - sx) * kt,
        y: sy + (ey - sy) * kt,
        ang: ang + rng.range(-0.45, 0.45),
      });
    }
  }
  for (let k = 0; k < 5; k++) {
    nodes.push({
      x: size * 0.5 + rng.range(-12, 12),
      y: size * (0.58 + k * 0.08),
      ang: Math.PI * 0.5 + rng.range(-0.6, 0.6),
    });
  }

  for (const n of nodes) {
    if (style === 'alpine_spruce') {
      // Dense rich emerald-forest Norway Spruce needle fronds
      const needles = 10;
      for (let i = 0; i < needles; i++) {
        const a = n.ang + ((i / (needles - 1)) * 2 - 1) * 1.12 + rng.range(-0.14, 0.14);
        const len = rng.range(18, 30);
        const wid = rng.range(4.2, 6.8);
        const shade = rng.range(0.82, 1.16);
        drawFoliageStamp(
          n.x + rng.range(-4, 4),
          n.y + rng.range(-4, 4),
          a,
          len,
          wid,
          [22 * shade, 54 * shade, 32 * shade],
          [44 * shade, 88 * shade, 48 * shade],
          0.42 + rng.range(0, 0.36),
          true
        );
      }
    } else if (style === 'alpine_larch') {
      // Feathery golden-olive & sunlit amber European Alpine Larch needle plumes
      const needles = 10;
      for (let i = 0; i < needles; i++) {
        const a = n.ang + ((i / (needles - 1)) * 2 - 1) * 1.18 + rng.range(-0.16, 0.16);
        const len = rng.range(16, 28);
        const wid = rng.range(3.6, 5.8);
        const golden = rng.chance(0.45);
        const shade = rng.range(0.84, 1.15);
        const c0: [number, number, number] = golden
          ? [118 * shade, 110 * shade, 36 * shade]
          : [56 * shade, 86 * shade, 38 * shade];
        const c1: [number, number, number] = golden
          ? [184 * shade, 162 * shade, 54 * shade]
          : [112 * shade, 138 * shade, 52 * shade];
        drawFoliageStamp(
          n.x + rng.range(-4, 4),
          n.y + rng.range(-4, 4),
          a,
          len,
          wid,
          c0,
          c1,
          0.42 + rng.range(0, 0.36),
          true
        );
      }
    } else if (style === 'himalaya_cedar') {
      // Wind-swept snow-dusted Himalayan Deodar / Tibetan Juniper sprays (deep blue-spruce + crisp white snow frost)
      const needles = 9;
      for (let i = 0; i < needles; i++) {
        const a = n.ang + ((i / (needles - 1)) * 2 - 1) * 1.08 + rng.range(-0.14, 0.14);
        const len = rng.range(16, 28);
        const wid = rng.range(4.5, 7.2);
        const frosted = n.y > size * 0.42 && rng.chance(0.44);
        const shade = rng.range(0.84, 1.14);
        const c0: [number, number, number] = frosted
          ? [164 * shade, 178 * shade, 192 * shade]
          : [28 * shade, 52 * shade, 48 * shade];
        const c1: [number, number, number] = frosted
          ? [226 * shade, 234 * shade, 244 * shade]
          : [56 * shade, 84 * shade, 76 * shade];
        drawFoliageStamp(
          n.x + rng.range(-5, 5),
          n.y + rng.range(-5, 5),
          a,
          len,
          wid,
          c0,
          c1,
          0.42 + rng.range(0, 0.38),
          true
        );
      }
    } else if (style === 'ponderosa_pine') {
      // Radiating fan of long Ponderosa pine needle tufts
      const needles = 13;
      for (let i = 0; i < needles; i++) {
        const a = n.ang + ((i / (needles - 1)) * 2 - 1) * 1.15 + rng.range(-0.15, 0.15);
        const len = rng.range(20, 34);
        const wid = rng.range(1.7, 2.8);
        const shade = rng.range(0.84, 1.14);
        drawFoliageStamp(
          n.x + rng.range(-4, 4),
          n.y + rng.range(-4, 4),
          a,
          len,
          wid,
          [56 * shade, 68 * shade, 34 * shade],
          [104 * shade, 116 * shade, 58 * shade],
          0.42 + rng.range(0, 0.35),
          true
        );
      }
    } else if (style === 'cottonwood') {
      // Broad shimmering heart-shaped riparian cottonwood leaves (olive green -> sunlit golden tips!)
      const leaves = 6;
      for (let i = 0; i < leaves; i++) {
        const a = n.ang + rng.range(-1.35, 1.35);
        const len = rng.range(16, 26);
        const wid = rng.range(10, 16);
        const warmGold = rng.chance(0.32) ? 1.0 : 0.0;
        const shade = rng.range(0.86, 1.14);
        const c0: [number, number, number] = warmGold
          ? [136 * shade, 118 * shade, 48 * shade]
          : [68 * shade, 94 * shade, 46 * shade];
        const c1: [number, number, number] = warmGold
          ? [194 * shade, 162 * shade, 64 * shade]
          : [118 * shade, 144 * shade, 62 * shade];
        drawFoliageStamp(
          n.x + rng.range(-8, 8),
          n.y + rng.range(-8, 8),
          a,
          len,
          wid,
          c0,
          c1,
          0.44 + rng.range(0, 0.36),
          false
        );
      }
    } else {
      // Dense gnarled Utah Juniper / Pinyon scale-needle sprays (dusty sage-olive)
      const tufts = 15;
      for (let i = 0; i < tufts; i++) {
        const a = n.ang + rng.range(-1.25, 1.25);
        const len = rng.range(9, 17);
        const wid = rng.range(2.6, 4.6);
        const shade = rng.range(0.82, 1.16);
        drawFoliageStamp(
          n.x + rng.range(-6, 6),
          n.y + rng.range(-6, 6),
          a,
          len,
          wid,
          [62 * shade, 70 * shade, 40 * shade],
          [112 * shade, 118 * shade, 68 * shade],
          0.40 + rng.range(0, 0.38),
          true
        );
      }
    }
  }

  // Dilate RGB slightly into alpha=0 border pixels so mipmap filtering never darkens leaf edges
  const outRgba = new Uint8Array(rgba);
  for (let pass = 0; pass < 2; pass++) {
    const src = new Uint8Array(outRgba);
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const p4 = (y * size + x) * 4;
        if (src[p4 + 3] > 20) continue;
        let rS = 0, gS = 0, bS = 0, cnt = 0;
        for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const n4 = ((y + oy) * size + (x + ox)) * 4;
          if (src[n4 + 3] > 40) {
            rS += src[n4];
            gS += src[n4 + 1];
            bS += src[n4 + 2];
            cnt++;
          }
        }
        if (cnt > 0) {
          outRgba[p4] = Math.round(rS / cnt);
          outRgba[p4 + 1] = Math.round(gS / cnt);
          outRgba[p4 + 2] = Math.round(bS / cnt);
        }
      }
    }
  }

  const normRgba = new Uint8Array(total * 4);
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (height[y * size + xp] - height[y * size + xm]) * 3.0;
      const dy = (height[yp * size + x] - height[ym * size + x]) * 3.0;
      const inv = 1 / Math.hypot(-dx, -dy, 1);
      const p4 = (y * size + x) * 4;
      normRgba[p4] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      normRgba[p4 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      normRgba[p4 + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      normRgba[p4 + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(outRgba, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  const normalMap = new THREE.DataTexture(normRgba, size, size, THREE.RGBAFormat);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.generateMipmaps = true;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.needsUpdate = true;

  const built = { map, normalMap };
  cachedTreeTex.set(style, built);
  return built;
}

interface TreeGeoBundle {
  woodGeo: THREE.BufferGeometry;
  foliageGeo: THREE.BufferGeometry;
  farFoliageGeo: THREE.BufferGeometry;
}

/**
 * Helper to append a curved 3x3 V-folded volumetric foliage bough card onto a tree anchor.
 */
function appendVolumetricBoughCard(
  fPos: number[],
  fUv: number[],
  fCol: number[],
  fIdx: number[],
  origin: THREE.Vector3,
  yaw: number,
  pitch: number,
  roll: number,
  cardW: number,
  cardH: number,
  aoInner: number,
  aoOuter: number
): void {
  const baseVert = fPos.length / 3;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
  const v = new THREE.Vector3();

  for (let r = 0; r <= 2; r++) {
    const rv = r / 2;
    const archZ = -rv * rv * cardH * 0.16;
    const shade = aoInner + (aoOuter - aoInner) * rv;
    for (let c = 0; c <= 2; c++) {
      const cu = c / 2;
      const lx = (cu - 0.5) * cardW;
      const cupZ = Math.abs(cu - 0.5) * cardW * 0.26;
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
}

function addTaperedWoodLimb(
  wPos: number[],
  wCol: number[],
  wIdx: number[],
  pts: THREE.Vector3[],
  rStart: number,
  rEnd: number,
  radialSegs: number,
  barkDark: THREE.Color,
  barkLight: THREE.Color
): void {
  const baseVert = wPos.length / 3;
  const rings = pts.length;
  const tang = new THREE.Vector3();
  const refUp = new THREE.Vector3();
  const right = new THREE.Vector3();
  const perp = new THREE.Vector3();
  const tmpCol = new THREE.Color();

  for (let r = 0; r < rings; r++) {
    const t = r / (rings - 1);
    // Slight root buttress flare at r === 0
    const flare = r === 0 ? 1.24 : 1.0;
    const rad = (rStart + (rEnd - rStart) * Math.pow(t, 0.85)) * flare;
    if (r === 0) tang.subVectors(pts[1], pts[0]).normalize();
    else if (r === rings - 1) tang.subVectors(pts[r], pts[r - 1]).normalize();
    else tang.subVectors(pts[r + 1], pts[r - 1]).normalize();

    refUp.set(Math.abs(tang.y) > 0.9 ? 1 : 0, Math.abs(tang.y) > 0.9 ? 0 : 1, 0);
    right.crossVectors(tang, refUp).normalize();
    perp.crossVectors(right, tang).normalize();

    tmpCol.copy(barkDark).lerp(barkLight, Math.min(1, t * 0.78 + 0.12));
    for (let s = 0; s < radialSegs; s++) {
      const a = (s / radialSegs) * Math.PI * 2 + t * 0.85;
      const flute = 1.0 + (r === 0 ? 0.16 : 0.08) * Math.sin(s * 3.0 + t * 4.0);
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
  for (let r = 0; r < rings - 1; r++) {
    const a0 = baseVert + r * radialSegs;
    const a1 = baseVert + (r + 1) * radialSegs;
    for (let s = 0; s < radialSegs; s++) {
      const sn = (s + 1) % radialSegs;
      wIdx.push(a0 + s, a0 + sn, a1 + s, a0 + sn, a1 + sn, a1 + s);
    }
  }
}

/**
 * Lights the foliage cards as one rounded crown instead of separate flat sheets: normals lean toward those of the
 * ellipsoid round the crown (the canopy material keeps them unflipped on card backs, see `crownNormals`), and
 * cards deep inside it are darker.
 */
function shapeCrownShading(geo: THREE.BufferGeometry): void {
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  const cy = box.min.y + (box.max.y - box.min.y) * 0.42;
  const rx = Math.max(0.1, (box.max.x - box.min.x) / 2);
  const ry = Math.max(0.1, (box.max.y - box.min.y) / 2);
  const rz = Math.max(0.1, (box.max.z - box.min.z) / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nor = geo.attributes.normal as THREE.BufferAttribute;
  const col = geo.attributes.color as THREE.BufferAttribute;
  const crown = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = (pos.getX(i) - cx) / rx;
    const y = (pos.getY(i) - cy) / ry;
    const z = (pos.getZ(i) - cz) / rz;
    const depth = Math.min(1, Math.hypot(x, y, z));
    crown.set(x / rx, y / ry, z / rz);
    if (crown.lengthSq() < 1e-8) crown.set(0, 1, 0);
    crown.normalize();
    n.fromBufferAttribute(nor, i);
    if (n.dot(crown) < 0) n.negate();
    n.multiplyScalar(0.4).addScaledVector(crown, 0.6).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
    const shade = 0.62 + 0.38 * THREE.MathUtils.smoothstep(depth, 0.2, 0.85);
    col.setXYZ(i, col.getX(i) * shade, col.getY(i) * shade, col.getZ(i) * shade);
  }
}

function finalizeTreeBundle(
  wPos: number[],
  wCol: number[],
  wIdx: number[],
  fPos: number[],
  fUv: number[],
  fCol: number[],
  fIdx: number[],
  farSpec: { cardCount: number; centerY: number; spreadR: number; cardW: number; cardH: number; seed: string }
): TreeGeoBundle {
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

  shapeCrownShading(foliageGeo);

  // Lightweight volumetric Far-LOD silhouette (visible 280..880m across the gorge!)
  const ffPos: number[] = [];
  const ffUv: number[] = [];
  const ffCol: number[] = [];
  const ffIdx: number[] = [];
  const rng = new SeededRandom(farSpec.seed);
  const v = new THREE.Vector3();
  for (let i = 0; i < farSpec.cardCount; i++) {
    const yaw = (i / farSpec.cardCount) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const pitch = rng.range(0.18, 0.56);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, rng.range(-0.2, 0.2), 'YXZ'));
    const ox = Math.sin(yaw) * farSpec.spreadR * rng.range(0.35, 0.85);
    const oz = Math.cos(yaw) * farSpec.spreadR * rng.range(0.35, 0.85);
    const oy = farSpec.centerY * rng.range(0.65, 1.05);
    const baseV = ffPos.length / 3;
    const hw = farSpec.cardW * 0.5;
    const hh = farSpec.cardH;
    const corners: [number, number, number, number, number][] = [
      [-hw, -hh * 0.2, 0, 0, 0.58],
      [hw, -hh * 0.2, 1, 0, 0.58],
      [-hw, hh * 0.8, 0, 1, 0.96],
      [hw, hh * 0.8, 1, 1, 0.96],
    ];
    for (const [lx, ly, cu, cv, shade] of corners) {
      v.set(lx, ly, 0).applyQuaternion(q);
      ffPos.push(v.x + ox, v.y + oy, v.z + oz);
      ffUv.push(cu, cv);
      ffCol.push(shade, shade, shade);
    }
    ffIdx.push(baseV, baseV + 1, baseV + 2, baseV + 1, baseV + 3, baseV + 2);
  }
  const farFoliageGeo = new THREE.BufferGeometry();
  farFoliageGeo.setAttribute('position', new THREE.Float32BufferAttribute(ffPos, 3));
  farFoliageGeo.setAttribute('uv', new THREE.Float32BufferAttribute(ffUv, 2));
  farFoliageGeo.setAttribute('color', new THREE.Float32BufferAttribute(ffCol, 3));
  farFoliageGeo.setIndex(ffIdx);
  farFoliageGeo.computeVertexNormals();
  shapeCrownShading(farFoliageGeo);

  return { woodGeo, foliageGeo, farFoliageGeo };
}

interface JuniperShape {
  seed: string;
  /** Stems rising from the base, how far each leans out, and the crown's height and half width (m). */
  stems: number;
  lean: number;
  height: number;
  spread: number;
  /** Share of the boughs that are dead: bare and silvered. */
  dead: number;
}

const JUNIPER_SHAPES: readonly JuniperShape[] = [
  { seed: 'juniper-round-v2', stems: 2, lean: 0.55, height: 4.4, spread: 2.0, dead: 0.1 },
  { seed: 'juniper-low-v2', stems: 3, lean: 1.0, height: 3.5, spread: 2.4, dead: 0.0 },
  { seed: 'juniper-old-v2', stems: 1, lean: 0.8, height: 5.0, spread: 1.9, dead: 0.25 },
];

/**
 * 1. Utah Juniper / Pinyon (~3.5-5m): several twisted stems under a dense rounded crown that starts low, one old
 * shape with dead silver limbs.
 */
function buildJuniperTreeGeo(shape: JuniperShape, lite: boolean): TreeGeoBundle {
  const rng = new SeededRandom(shape.seed);
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x3a2e25);
  const barkLight = new THREE.Color(0x746556);
  const deadDark = new THREE.Color(0x6b6259);
  const deadLight = new THREE.Color(0xa89e90);
  const lean0 = rng.range(0, Math.PI * 2);

  const tuft = (at: THREE.Vector3, size: number, ao: number, cards: number) => {
    const out = Math.atan2(at.x, at.z);
    for (let k = 0; k < cards; k++) {
      const w = rng.range(1.4, 1.9) * size;
      appendVolumetricBoughCard(
        fPos, fUv, fCol, fIdx,
        at.clone().add(new THREE.Vector3(rng.range(-0.22, 0.22), rng.range(-0.3, 0.1), rng.range(-0.22, 0.22))),
        out + (k / cards) * Math.PI * 2 + rng.range(-0.5, 0.5),
        rng.range(0.1, 0.95),
        rng.range(-0.4, 0.4),
        w,
        w * rng.range(0.88, 1.1),
        ao * 0.6,
        ao
      );
    }
  };

  for (let st = 0; st < shape.stems; st++) {
    const az = lean0 + (st / shape.stems) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const top = shape.height * rng.range(0.68, 0.8);
    const stem: THREE.Vector3[] = [];
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const out = shape.lean * Math.pow(t, 0.8);
      stem.push(
        new THREE.Vector3(
          Math.cos(az) * out + (i > 0 ? rng.range(-0.14, 0.14) : 0),
          -0.35 + (top + 0.35) * t,
          Math.sin(az) * out + (i > 0 ? rng.range(-0.14, 0.14) : 0)
        )
      );
    }
    addTaperedWoodLimb(wPos, wCol, wIdx, stem, shape.stems === 1 ? 0.3 : 0.2, 0.05, 6, barkDark, barkLight);
    tuft(stem[4], 1.15, 1.0, lite ? 2 : 4);

    const boughs = Math.round(12 / shape.stems) + 1;
    for (let b = 0; b < boughs; b++) {
      const t = 0.22 + (b / boughs) * 0.7;
      const seg = Math.min(3, Math.floor(t * 4));
      const p0 = stem[seg].clone().lerp(stem[seg + 1], t * 4 - seg);
      const bAz = az + (shape.stems > 1 ? rng.range(-1.7, 1.7) : b * 2.4 + rng.range(-0.4, 0.4));
      // Widest a third of the way up, so the crown closes into a dome
      const reach = shape.spread * Math.sqrt(Math.max(0.1, 1 - Math.pow((t - 0.35) / 0.75, 2))) * rng.range(0.6, 0.95);
      const lift = rng.range(0.25, 0.75);
      const dead = rng.chance(shape.dead);
      const p1 = p0.clone().add(new THREE.Vector3(Math.cos(bAz) * reach * 0.5, lift * 0.35, Math.sin(bAz) * reach * 0.5));
      const p2 = p0.clone().add(new THREE.Vector3(Math.cos(bAz + 0.25) * reach, lift, Math.sin(bAz + 0.25) * reach));
      addTaperedWoodLimb(wPos, wCol, wIdx, [p0, p1, p2], 0.095, 0.022, 4, dead ? deadDark : barkDark, dead ? deadLight : barkLight);
      if (dead) continue;
      tuft(p1.clone().add(new THREE.Vector3(0, 0.25, 0)), 0.95, 0.76, lite || shape.stems > 1 ? 1 : 2);
      tuft(p2, 1.0, 0.96, lite ? 2 : 3);
    }
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 9,
    centerY: shape.height * 0.52,
    spreadR: shape.spread * 0.75,
    cardW: shape.spread * 1.35,
    cardH: shape.height * 0.52,
    seed: `far-${shape.seed}`,
  });
}

interface PineShape {
  seed: string;
  height: number;
  /** Height of the lowest live branch, the longest branch, and how pointed the crown is (0 flat-topped, 1 cone). */
  clear: number;
  reach: number;
  point: number;
  branches: number;
}

const PINE_SHAPES: readonly PineShape[] = [
  // Old trees: long bare bole, irregular rounded crown. Young ones: narrow and pointed, branched low.
  { seed: 'ponderosa-old-v2', height: 10.6, clear: 3.6, reach: 2.7, point: 0.35, branches: 25 },
  { seed: 'ponderosa-young-v2', height: 9.0, clear: 1.7, reach: 2.0, point: 0.95, branches: 25 },
];

/** 2. Rim Ponderosa Pine (~9-10.5m) for high rims, Bryce & Black Gorge: foliage in clumps at the branch ends. */
function buildPonderosaPineGeo(shape: PineShape, lite: boolean): TreeGeoBundle {
  const rng = new SeededRandom(shape.seed);
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x3f291e);
  const barkLight = new THREE.Color(0x8a5638);

  const trunk: THREE.Vector3[] = [];
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const j = i > 0 && i < 4 ? 0.12 : 0;
    trunk.push(new THREE.Vector3(rng.range(-j, j), -0.5 + (shape.height + 0.3) * t, rng.range(-j, j)));
  }
  addTaperedWoodLimb(wPos, wCol, wIdx, trunk, shape.height * 0.033, 0.05, 7, barkDark, barkLight);

  const clump = (at: THREE.Vector3, az: number, size: number, ao: number, cards: number) => {
    for (let k = 0; k < cards; k++) {
      const w = rng.range(1.15, 1.55) * size;
      appendVolumetricBoughCard(
        fPos, fUv, fCol, fIdx,
        at.clone().add(new THREE.Vector3(rng.range(-0.15, 0.15), rng.range(-0.15, 0.12), rng.range(-0.15, 0.15))),
        // (yaw turns the card's +z to (sin, cos), the branch runs along (cos, sin))
        Math.PI / 2 - az + (k - (cards - 1) / 2) * 1.15 + rng.range(-0.3, 0.3),
        rng.range(0.35, 1.15),
        rng.range(-0.3, 0.3),
        w,
        w * rng.range(0.9, 1.15),
        ao * 0.6,
        ao
      );
    }
  };

  const az0 = rng.range(0, Math.PI * 2);
  for (let b = 0; b < shape.branches; b++) {
    const t = (b + rng.range(0, 0.8)) / shape.branches;
    const y = shape.clear + (shape.height - 0.5 - shape.clear) * t;
    // Golden-angle spiral with gaps where a branch was lost
    const az = az0 + b * 2.39996 + rng.range(-0.3, 0.3);
    const cone = 1 - t * 0.85;
    const dome = Math.sqrt(Math.max(0.08, 1 - Math.pow(Math.abs(t - 0.4) / 0.68, 2.2)));
    const len = shape.reach * (cone * shape.point + dome * (1 - shape.point)) * rng.range(0.68, 1.12);
    const droop = (1 - t) * 0.3;
    const p0 = new THREE.Vector3(0, y, 0);
    const p1 = new THREE.Vector3(Math.cos(az) * len * 0.55, y - droop, Math.sin(az) * len * 0.55);
    const p2 = new THREE.Vector3(Math.cos(az) * len, y - droop + rng.range(0.1, 0.45), Math.sin(az) * len);
    addTaperedWoodLimb(wPos, wCol, wIdx, [p0, p1, p2], 0.04 + len * 0.022, 0.02, 4, barkDark, barkLight);
    const size = 0.72 + 0.17 * len;
    const ao = 0.8 + 0.2 * t;
    clump(p2, az, size, ao, lite ? 1 : 2);
    clump(p1, az, size * 0.95, ao * 0.86, 1);
  }
  for (let k = 0; k < 3; k++) {
    clump(new THREE.Vector3(0, shape.height - 0.7 - k * 0.35, 0), az0 + k * 2.1, 0.8 + k * 0.12, 1.0, 1);
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 11,
    centerY: shape.clear + (shape.height - shape.clear) * 0.45,
    spreadR: shape.reach * 0.55,
    cardW: shape.reach * 1.35,
    cardH: (shape.height - shape.clear) * 0.62,
    seed: `far-${shape.seed}`,
  });
}

/**
 * 3. Towering Riparian Canyon Cottonwood (~9.5m base height) for lush river floor oases.
 */
function buildCottonwoodTreeGeo(): TreeGeoBundle {
  const rng = new SeededRandom('hero-cottonwood-v1');
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x4b453a);
  const barkLight = new THREE.Color(0x887f6e);

  const trunk = [
    new THREE.Vector3(0, -0.45, 0),
    new THREE.Vector3(0.12, 1.35, 0.06),
    new THREE.Vector3(-0.08, 2.90, -0.05),
    new THREE.Vector3(0.05, 4.35, 0.08),
  ];
  addTaperedWoodLimb(wPos, wCol, wIdx, trunk, 0.42, 0.22, 6, barkDark, barkLight);

  const anchors: { pos: THREE.Vector3; ao: number; scale: number }[] = [];
  // 5 spreading soaring main limbs creating a broad shady oasis canopy
  for (let b = 0; b < 5; b++) {
    const az = (b / 5) * Math.PI * 2 + rng.range(-0.28, 0.28);
    const p0 = trunk[b < 2 ? 2 : 3].clone();
    const reach = rng.range(2.6, 3.8);
    const topH = rng.range(7.2, 9.4);
    const p1 = new THREE.Vector3(Math.cos(az) * reach * 0.45, (p0.y + topH) * 0.52, Math.sin(az) * reach * 0.45);
    const p2 = new THREE.Vector3(Math.cos(az) * reach, topH, Math.sin(az) * reach);
    addTaperedWoodLimb(wPos, wCol, wIdx, [p0, p1, p2], 0.18, 0.04, 5, barkDark, barkLight);
    anchors.push({ pos: p1, ao: 0.68, scale: 1.05 }, { pos: p2, ao: 0.96, scale: 1.25 });

    for (let st = 0; st < 2; st++) {
      const sAz = az + (st === 0 ? -0.68 : 0.68);
      const sStart = p1.clone().lerp(p2, st === 0 ? 0.35 : 0.72);
      const sEnd = sStart.clone().add(new THREE.Vector3(Math.cos(sAz) * 1.65, rng.range(0.6, 1.35), Math.sin(sAz) * 1.65));
      addTaperedWoodLimb(wPos, wCol, wIdx, [sStart, sEnd], 0.08, 0.025, 4, barkDark, barkLight);
      anchors.push({ pos: sEnd, ao: 0.94, scale: 1.12 });
    }
  }
  anchors.push({ pos: new THREE.Vector3(0, 8.6, 0), ao: 1.0, scale: 1.35 });

  for (const anc of anchors) {
    const baseYaw = Math.atan2(anc.pos.x, anc.pos.z);
    for (let k = 0; k < 2; k++) {
      appendVolumetricBoughCard(
        fPos, fUv, fCol, fIdx,
        anc.pos.clone().add(new THREE.Vector3(rng.range(-0.3, 0.3), rng.range(-0.2, 0.25), rng.range(-0.3, 0.3))),
        baseYaw + k * 1.48 + rng.range(-0.5, 0.5),
        rng.range(0.22, 0.82),
        rng.range(-0.4, 0.4),
        rng.range(2.2, 3.0) * anc.scale,
        rng.range(2.0, 2.8) * anc.scale,
        anc.ao * 0.56,
        anc.ao
      );
    }
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 10,
    centerY: 6.2,
    spreadR: 2.4,
    cardW: 4.8,
    cardH: 4.6,
    seed: 'far-cottonwood',
  });
}

/**
 * 4. Giant Fluted Saguaro Cactus (~5.2m tall) with 2 curving iconic arms & baked rib crease AO.
 */
function buildSaguaroCactusGeo(highDetail: boolean): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const baseDark = new THREE.Color(0x283823);
  const ribLit = new THREE.Color(0x526b42);
  const crownCol = new THREE.Color(0x748854);
  const tmp = new THREE.Color();

  const radSegs = highDetail ? 24 : 12;
  const ribCount = highDetail ? 12 : 6;

  const appendFlutedTube = (pts: THREE.Vector3[], radii: number[]) => {
    const baseVert = positions.length / 3;
    const tang = new THREE.Vector3();
    const refUp = new THREE.Vector3();
    const right = new THREE.Vector3();
    const perp = new THREE.Vector3();

    for (let r = 0; r < pts.length; r++) {
      const t = r / (pts.length - 1);
      const rad = radii[r];
      if (r === 0) tang.subVectors(pts[1], pts[0]).normalize();
      else if (r === pts.length - 1) tang.subVectors(pts[r], pts[r - 1]).normalize();
      else tang.subVectors(pts[r + 1], pts[r - 1]).normalize();
      refUp.set(Math.abs(tang.y) > 0.9 ? 1 : 0, Math.abs(tang.y) > 0.9 ? 0 : 1, 0);
      right.crossVectors(tang, refUp).normalize();
      perp.crossVectors(right, tang).normalize();

      for (let s = 0; s < radSegs; s++) {
        const a = (s / radSegs) * Math.PI * 2;
        const rib = 0.5 + 0.5 * Math.cos(a * ribCount);
        const effR = rad * (0.86 + rib * 0.22);
        const ca = Math.cos(a) * effR;
        const sa = Math.sin(a) * effR;
        positions.push(
          pts[r].x + right.x * ca + perp.x * sa,
          pts[r].y + right.y * ca + perp.y * sa,
          pts[r].z + right.z * ca + perp.z * sa
        );
        // Dark accordion flute troughs + sunlit sage-olive rib crests
        const fluteAO = 0.68 + rib * 0.34;
        tmp.copy(baseDark).lerp(t > 0.85 ? crownCol : ribLit, Math.min(1, t * 0.8 + 0.2)).multiplyScalar(fluteAO);
        colors.push(tmp.r, tmp.g, tmp.b);
      }
    }
    for (let r = 0; r < pts.length - 1; r++) {
      const a0 = baseVert + r * radSegs;
      const a1 = baseVert + (r + 1) * radSegs;
      for (let s = 0; s < radSegs; s++) {
        const sn = (s + 1) % radSegs;
        indices.push(a0 + s, a0 + sn, a1 + s, a0 + sn, a1 + sn, a1 + s);
      }
    }
  };

  // Main columnar trunk
  appendFlutedTube(
    [
      new THREE.Vector3(0, -0.25, 0),
      new THREE.Vector3(0, 1.1, 0),
      new THREE.Vector3(0.03, 2.4, 0.02),
      new THREE.Vector3(0.04, 3.8, 0.01),
      new THREE.Vector3(0.02, 4.95, 0),
      new THREE.Vector3(0.02, 5.25, 0),
    ],
    [0.24, 0.28, 0.30, 0.28, 0.24, 0.05]
  );

  // Right curving elbow arm
  appendFlutedTube(
    [
      new THREE.Vector3(0.16, 2.05, 0),
      new THREE.Vector3(0.76, 2.12, 0.08),
      new THREE.Vector3(1.06, 2.52, 0.10),
      new THREE.Vector3(1.08, 3.45, 0.08),
      new THREE.Vector3(1.04, 4.22, 0.06),
      new THREE.Vector3(1.04, 4.44, 0.06),
    ],
    [0.14, 0.19, 0.21, 0.21, 0.18, 0.04]
  );

  // Left higher curving elbow arm
  appendFlutedTube(
    [
      new THREE.Vector3(-0.16, 2.65, -0.04),
      new THREE.Vector3(-0.68, 2.74, -0.14),
      new THREE.Vector3(-0.92, 3.12, -0.16),
      new THREE.Vector3(-0.94, 3.92, -0.14),
      new THREE.Vector3(-0.92, 4.52, -0.12),
      new THREE.Vector3(-0.92, 4.70, -0.12),
    ],
    [0.13, 0.17, 0.19, 0.18, 0.16, 0.04]
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 5. Radiating Desert Ocotillo cane fan with fiery crimson-orange blossom tips (~3.4m tall).
 */
function buildOcotilloGeo(): THREE.BufferGeometry {
  const rng = new SeededRandom('desert-ocotillo-v1');
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const baseCol = new THREE.Color(0x454434);
  const caneCol = new THREE.Color(0x636b46);
  const bloomCol = new THREE.Color(0xc83a1b);

  const caneCount = 13;
  for (let c = 0; c < caneCount; c++) {
    const az = (c / caneCount) * Math.PI * 2 + rng.range(-0.22, 0.22);
    const tilt = rng.range(0.24, 0.68);
    const len = rng.range(2.4, 3.6);
    const pts: THREE.Vector3[] = [];
    for (let s = 0; s <= 4; s++) {
      const t = s / 4;
      const arch = Math.pow(t, 1.35) * len * Math.sin(tilt);
      const y = t * len * Math.cos(tilt * 0.72) - 0.06;
      pts.push(new THREE.Vector3(Math.cos(az) * arch, y, Math.sin(az) * arch));
    }
    addTaperedWoodLimb(wPos, wCol, wIdx, pts.slice(0, 4), 0.032, 0.016, 4, baseCol, caneCol);
    // Crimson floral tip spike
    addTaperedWoodLimb(wPos, wCol, wIdx, pts.slice(3, 5), 0.028, 0.008, 4, bloomCol, bloomCol);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(wCol, 3));
  geo.setIndex(wIdx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 6. Tall Pyramidal Alpine Norway Spruce (~12.4m base height) for dense Alpine Gorge conifer forests.
 */
function buildAlpineSpruceGeo(): TreeGeoBundle {
  const rng = new SeededRandom('hero-alpine-spruce-v1');
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x2e2119);
  const barkLight = new THREE.Color(0x543c2e);

  const trunk = [
    new THREE.Vector3(0, -0.55, 0),
    new THREE.Vector3(0.04, 3.0, -0.03),
    new THREE.Vector3(-0.03, 6.2, 0.04),
    new THREE.Vector3(0.02, 9.4, 0.01),
    new THREE.Vector3(0.0, 12.2, 0.0),
  ];
  addTaperedWoodLimb(wPos, wCol, wIdx, trunk, 0.30, 0.035, 6, barkDark, barkLight);

  // 7 sweeping pyramidal branch whorls from low skirt up to narrow pointed alpine crown
  const tiers = [
    { y: 2.0, count: 5, reach: 2.65, scale: 1.18, ao: 0.60 },
    { y: 3.6, count: 5, reach: 2.40, scale: 1.12, ao: 0.68 },
    { y: 5.2, count: 5, reach: 2.05, scale: 1.04, ao: 0.76 },
    { y: 6.7, count: 5, reach: 1.68, scale: 0.94, ao: 0.84 },
    { y: 8.2, count: 4, reach: 1.28, scale: 0.82, ao: 0.90 },
    { y: 9.6, count: 4, reach: 0.88, scale: 0.70, ao: 0.96 },
    { y: 10.9, count: 3, reach: 0.52, scale: 0.56, ao: 1.00 },
  ];

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    for (let b = 0; b < tier.count; b++) {
      const az = (b / tier.count) * Math.PI * 2 + ti * 0.64 + rng.range(-0.22, 0.22);
      const rLen = tier.reach * rng.range(0.86, 1.14);
      const p0 = new THREE.Vector3(0, tier.y, 0);
      const p1 = new THREE.Vector3(Math.cos(az) * rLen * 0.52, tier.y - 0.36, Math.sin(az) * rLen * 0.52);
      const p2 = new THREE.Vector3(Math.cos(az) * rLen, tier.y - 0.24, Math.sin(az) * rLen);
      addTaperedWoodLimb(wPos, wCol, wIdx, [p0, p1, p2], 0.085 * tier.scale, 0.018, 4, barkDark, barkLight);

      for (const pt of [p1, p2]) {
        appendVolumetricBoughCard(
          fPos, fUv, fCol, fIdx,
          pt.clone().add(new THREE.Vector3(0, 0.06, 0)),
          az + rng.range(-0.32, 0.32),
          rng.range(0.58, 1.05),
          rng.range(-0.22, 0.22),
          rng.range(1.55, 2.15) * tier.scale,
          rng.range(1.45, 2.05) * tier.scale,
          tier.ao * 0.54,
          tier.ao
        );
      }
    }
  }
  for (let k = 0; k < 2; k++) {
    appendVolumetricBoughCard(
      fPos, fUv, fCol, fIdx,
      new THREE.Vector3(0, 11.4, 0),
      k * 1.57,
      0.12,
      0,
      1.15,
      1.75,
      0.74,
      1.0
    );
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 10,
    centerY: 6.6,
    spreadR: 1.35,
    cardW: 3.6,
    cardH: 7.4,
    seed: 'far-alpine-spruce',
  });
}

/**
 * 7. Feathery Golden-Olive European Alpine Larch (~9.8m base height) for Alpine Gorge warm conifer contrast.
 */
function buildAlpineLarchGeo(): TreeGeoBundle {
  const rng = new SeededRandom('hero-alpine-larch-v1');
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x453024);
  const barkLight = new THREE.Color(0x76533e);

  const trunk = [
    new THREE.Vector3(0, -0.5, 0),
    new THREE.Vector3(0.08, 2.4, -0.04),
    new THREE.Vector3(-0.05, 5.0, 0.06),
    new THREE.Vector3(0.03, 7.6, 0.02),
    new THREE.Vector3(0.0, 9.8, 0.0),
  ];
  addTaperedWoodLimb(wPos, wCol, wIdx, trunk, 0.26, 0.035, 6, barkDark, barkLight);

  const tiers = [
    { y: 2.5, count: 4, reach: 2.35, scale: 1.12, ao: 0.66 },
    { y: 4.1, count: 5, reach: 2.10, scale: 1.04, ao: 0.76 },
    { y: 5.7, count: 5, reach: 1.72, scale: 0.94, ao: 0.85 },
    { y: 7.2, count: 4, reach: 1.25, scale: 0.82, ao: 0.93 },
    { y: 8.6, count: 3, reach: 0.72, scale: 0.68, ao: 1.00 },
  ];

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    for (let b = 0; b < tier.count; b++) {
      const az = (b / tier.count) * Math.PI * 2 + ti * 0.82 + rng.range(-0.28, 0.28);
      const rLen = tier.reach * rng.range(0.84, 1.16);
      const p0 = new THREE.Vector3(0, tier.y, 0);
      const p1 = new THREE.Vector3(Math.cos(az) * rLen * 0.55, tier.y - 0.18, Math.sin(az) * rLen * 0.55);
      const p2 = new THREE.Vector3(Math.cos(az) * rLen, tier.y + 0.16, Math.sin(az) * rLen);
      addTaperedWoodLimb(wPos, wCol, wIdx, [p0, p1, p2], 0.075 * tier.scale, 0.018, 4, barkDark, barkLight);

      for (const pt of [p1, p2]) {
        appendVolumetricBoughCard(
          fPos, fUv, fCol, fIdx,
          pt.clone().add(new THREE.Vector3(0, 0.10, 0)),
          az + rng.range(-0.36, 0.36),
          rng.range(0.42, 0.88),
          rng.range(-0.26, 0.26),
          rng.range(1.65, 2.25) * tier.scale,
          rng.range(1.45, 2.0) * tier.scale,
          tier.ao * 0.58,
          tier.ao
        );
      }
    }
  }
  for (let k = 0; k < 2; k++) {
    appendVolumetricBoughCard(
      fPos, fUv, fCol, fIdx,
      new THREE.Vector3(0, 9.2, 0),
      k * 1.57,
      0.16,
      0,
      1.3,
      1.7,
      0.74,
      1.0
    );
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 9,
    centerY: 5.5,
    spreadR: 1.4,
    cardW: 3.4,
    cardH: 5.8,
    seed: 'far-alpine-larch',
  });
}

/**
 * 8. Wind-Sculpted Snow-Dusted Himalayan Deodar Cedar / Stunted Tibetan Juniper (~6.8m base height).
 */
function buildHimalayaCedarGeo(): TreeGeoBundle {
  const rng = new SeededRandom('hero-himalaya-cedar-v1');
  const wPos: number[] = [], wCol: number[] = [], wIdx: number[] = [];
  const fPos: number[] = [], fUv: number[] = [], fCol: number[] = [], fIdx: number[] = [];
  const barkDark = new THREE.Color(0x2d2c30);
  const barkLight = new THREE.Color(0x5c5b60);

  // Wind-bent gnarled Himalayan trunk leaning slightly from ridge gales
  const trunk = [
    new THREE.Vector3(0, -0.45, 0),
    new THREE.Vector3(0.18, 1.5, 0.08),
    new THREE.Vector3(0.42, 3.2, 0.14),
    new THREE.Vector3(0.55, 5.0, 0.10),
    new THREE.Vector3(0.48, 6.6, 0.06),
  ];
  addTaperedWoodLimb(wPos, wCol, wIdx, trunk, 0.28, 0.045, 6, barkDark, barkLight);

  const tiers = [
    { idx: 1, count: 4, reach: 2.35, scale: 1.12, ao: 0.66 },
    { idx: 2, count: 4, reach: 2.05, scale: 1.02, ao: 0.78 },
    { idx: 3, count: 4, reach: 1.55, scale: 0.90, ao: 0.90 },
    { idx: 4, count: 3, reach: 0.92, scale: 0.78, ao: 1.00 },
  ];

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    const base = trunk[tier.idx];
    for (let b = 0; b < tier.count; b++) {
      const az = (b / tier.count) * Math.PI * 2 + ti * 0.72 + rng.range(-0.26, 0.26);
      const rLen = tier.reach * rng.range(0.84, 1.18);
      const p1 = base.clone().add(new THREE.Vector3(Math.cos(az) * rLen * 0.52 + 0.18, -0.14, Math.sin(az) * rLen * 0.52));
      const p2 = base.clone().add(new THREE.Vector3(Math.cos(az) * rLen + 0.28, -0.05, Math.sin(az) * rLen));
      addTaperedWoodLimb(wPos, wCol, wIdx, [base, p1, p2], 0.095 * tier.scale, 0.022, 4, barkDark, barkLight);

      for (const pt of [p1, p2]) {
        appendVolumetricBoughCard(
          fPos, fUv, fCol, fIdx,
          pt.clone().add(new THREE.Vector3(0, 0.08, 0)),
          az + rng.range(-0.35, 0.35),
          rng.range(0.68, 1.12),
          rng.range(-0.24, 0.24),
          rng.range(1.65, 2.30) * tier.scale,
          rng.range(1.35, 1.85) * tier.scale,
          tier.ao * 0.58,
          tier.ao
        );
      }
    }
  }

  return finalizeTreeBundle(wPos, wCol, wIdx, fPos, fUv, fCol, fIdx, {
    cardCount: 8,
    centerY: 3.9,
    spreadR: 1.65,
    cardW: 3.4,
    cardH: 3.8,
    seed: 'far-himalaya-cedar',
  });
}

type TreeSpeciesKey =
  | 'juniper'
  | 'ponderosa'
  | 'cottonwood'
  | 'saguaro'
  | 'ocotillo'
  | 'alpine_spruce'
  | 'alpine_larch'
  | 'himalaya_cedar';

function mergeLocalBounds(a: GeoLocalBounds, b: GeoLocalBounds): GeoLocalBounds {
  return {
    radiusXZ: Math.max(a.radiusXZ, b.radiusXZ),
    minY: Math.min(a.minY, b.minY),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

interface CachedTreeGeos {
  juniper: TreeGeoBundle[];
  ponderosa: TreeGeoBundle[];
  cottonwood: TreeGeoBundle;
  alpine_spruce: TreeGeoBundle;
  alpine_larch: TreeGeoBundle;
  himalaya_cedar: TreeGeoBundle;
  saguaroNear: THREE.BufferGeometry;
  saguaroFar: THREE.BufferGeometry;
  ocotillo: THREE.BufferGeometry;
  bounds: Record<TreeSpeciesKey, GeoLocalBounds>;
}
/** Keyed by lite: phones get fewer cards per bough. */
const cachedTreeGeos = new Map<boolean, CachedTreeGeos>();

function getCachedTreeGeos(lite: boolean): CachedTreeGeos {
  const existing = cachedTreeGeos.get(lite);
  if (existing) return existing;
  // Phones draw one shape per species: every extra shape is another set of draw calls per chunk
  const juniper = (lite ? JUNIPER_SHAPES.slice(0, 1) : JUNIPER_SHAPES).map((sh) => buildJuniperTreeGeo(sh, lite));
  const ponderosa = (lite ? PINE_SHAPES.slice(0, 1) : PINE_SHAPES).map((sh) => buildPonderosaPineGeo(sh, lite));
  const variantBounds = (variants: TreeGeoBundle[]) =>
    variants
      .map((v) => mergeLocalBounds(computeGeoLocalBounds(v.woodGeo), computeGeoLocalBounds(v.foliageGeo)))
      .reduce(mergeLocalBounds);
  const cottonwood = buildCottonwoodTreeGeo();
  const alpine_spruce = buildAlpineSpruceGeo();
  const alpine_larch = buildAlpineLarchGeo();
  const himalaya_cedar = buildHimalayaCedarGeo();
  const saguaroNear = buildSaguaroCactusGeo(true);
  const saguaroFar = buildSaguaroCactusGeo(false);
  const ocotillo = buildOcotilloGeo();
  const built: CachedTreeGeos = {
    juniper,
    ponderosa,
    cottonwood,
    alpine_spruce,
    alpine_larch,
    himalaya_cedar,
    saguaroNear,
    saguaroFar,
    ocotillo,
    bounds: {
      juniper: variantBounds(juniper),
      ponderosa: variantBounds(ponderosa),
      cottonwood: mergeLocalBounds(computeGeoLocalBounds(cottonwood.woodGeo), computeGeoLocalBounds(cottonwood.foliageGeo)),
      alpine_spruce: mergeLocalBounds(computeGeoLocalBounds(alpine_spruce.woodGeo), computeGeoLocalBounds(alpine_spruce.foliageGeo)),
      alpine_larch: mergeLocalBounds(computeGeoLocalBounds(alpine_larch.woodGeo), computeGeoLocalBounds(alpine_larch.foliageGeo)),
      himalaya_cedar: mergeLocalBounds(computeGeoLocalBounds(himalaya_cedar.woodGeo), computeGeoLocalBounds(himalaya_cedar.foliageGeo)),
      saguaro: computeGeoLocalBounds(saguaroNear),
      ocotillo: computeGeoLocalBounds(ocotillo),
    },
  };
  cachedTreeGeos.set(lite, built);
  return built;
}

interface BiomeTreeMix {
  juniperRate: number;
  ponderosaRate: number;
  cottonwoodRate: number;
  saguaroRate: number;
  ocotilloRate: number;
  alpineSpruceRate: number;
  alpineLarchRate: number;
  himalayaCedarRate: number;
  benchDensity: number;
}

const BIOME_TREE_MIX: Record<CanyonBiomeId, BiomeTreeMix> = {
  kaibab: { juniperRate: 1.0, ponderosaRate: 0.9, cottonwoodRate: 1.0, saguaroRate: 0.55, ocotilloRate: 0.65, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 1.5 },
  vermilion: { juniperRate: 0.9, ponderosaRate: 0.5, cottonwoodRate: 1.25, saguaroRate: 1.25, ocotilloRate: 1.0, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 0.95 },
  black_gorge: { juniperRate: 0.85, ponderosaRate: 1.35, cottonwoodRate: 0.85, saguaroRate: 0.0, ocotilloRate: 0.0, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 0.9 },
  bryce: { juniperRate: 1.0, ponderosaRate: 1.45, cottonwoodRate: 0.65, saguaroRate: 0.0, ocotilloRate: 0.2, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 1.1 },
  painted: { juniperRate: 0.45, ponderosaRate: 0.0, cottonwoodRate: 0.45, saguaroRate: 1.35, ocotilloRate: 1.35, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 0.65 },
  marble: { juniperRate: 0.85, ponderosaRate: 0.45, cottonwoodRate: 1.2, saguaroRate: 0.45, ocotilloRate: 0.5, alpineSpruceRate: 0, alpineLarchRate: 0, himalayaCedarRate: 0, benchDensity: 0.9 },
  alpine_gorge: { juniperRate: 0.0, ponderosaRate: 0.0, cottonwoodRate: 0.0, saguaroRate: 0.0, ocotilloRate: 0.0, alpineSpruceRate: 1.55, alpineLarchRate: 0.95, himalayaCedarRate: 0.0, benchDensity: 1.65 },
  himalaya: { juniperRate: 0.0, ponderosaRate: 0.0, cottonwoodRate: 0.0, saguaroRate: 0.0, ocotilloRate: 0.0, alpineSpruceRate: 0.0, alpineLarchRate: 0.0, himalayaCedarRate: 0.55, benchDensity: 0.38 },
};

/**
 * Builds elevation-aware hero canyon trees (Utah Junipers, Rim Ponderosa Pines, Riparian Cottonwoods),
 * Giant Saguaro Cacti, Ocotillos, and mid-ground bench/wall vegetation across the entire canyon.
 */
export function buildBiomeTrees(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  worldGeo: CanyonWorldGeometry | undefined,
  theme: CanyonTheme,
  isSoftware = false,
  isMobileLite = false,
  trackClearance?: TrackClearanceIndex
): BiomeTreesRig {
  const rootGroup = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];

  if (isSoftware) {
    return {
      group: rootGroup,
      updateVisibility() {},
      dispose() {},
    };
  }

  const mix = BIOME_TREE_MIX[theme.biomeId];
  const geos = getCachedTreeGeos(isMobileLite);
  const clearance = trackClearance ?? new TrackClearanceIndex(path);
  const juniperTex = getCachedTreeFoliageTextures('juniper_pine');
  const ponderosaTex = getCachedTreeFoliageTextures('ponderosa_pine');
  const cottonwoodTex = getCachedTreeFoliageTextures('cottonwood');
  const spruceTex = getCachedTreeFoliageTextures('alpine_spruce');
  const larchTex = getCachedTreeFoliageTextures('alpine_larch');
  const cedarTex = getCachedTreeFoliageTextures('himalaya_cedar');
  const useAlphaToCov = !isMobileLite && !isSoftware;

  const makeWoodMat = (key: string, heightScale: number, swayAmp: number) => {
    const m = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
    });
    applyCanyonFoliageShader(m, uniforms, swayAmp, new THREE.Color(0.18, 0.14, 0.10), key, {
      normalUpBlend: 0.06,
      useInstLit: true,
      tintVariance: 0.12,
      heightScale,
    });
    disposables.push(m);
    return m;
  };

  const makeCanopyMat = (
    tex: TreeFoliageTextures,
    key: string,
    transCol: THREE.Color,
    heightScale: number,
    swayAmp: number
  ) => {
    const m = new THREE.MeshStandardMaterial({
      map: tex.map,
      normalMap: tex.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      vertexColors: true,
      alphaTest: useAlphaToCov ? 0.28 : 0.40,
      alphaToCoverage: useAlphaToCov,
      roughness: 0.84,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    applyCanyonFoliageShader(m, uniforms, swayAmp, transCol, key, {
      normalUpBlend: 0.2,
      crownNormals: true,
      useInstLit: true,
      tintVariance: 0.18,
      heightScale,
    });
    disposables.push(m);
    return m;
  };

  const juniperWoodMat = makeWoodMat('tree-juniper-wood', 4.5, 0.016);
  const juniperLeafMat = makeCanopyMat(juniperTex, 'tree-juniper-leaf', new THREE.Color(0.50, 0.58, 0.30), 4.5, 0.036);
  const pineWoodMat = makeWoodMat('tree-pine-wood', 10.0, 0.022);
  const pineLeafMat = makeCanopyMat(ponderosaTex, 'tree-pine-leaf', new THREE.Color(0.42, 0.58, 0.28), 10.0, 0.048);
  const cottonWoodMat = makeWoodMat('tree-cotton-wood', 9.5, 0.024);
  const cottonLeafMat = makeCanopyMat(cottonwoodTex, 'tree-cotton-leaf', new THREE.Color(0.82, 0.78, 0.30), 9.5, 0.065);
  const spruceWoodMat = makeWoodMat('tree-spruce-wood', 12.0, 0.020);
  const spruceLeafMat = makeCanopyMat(spruceTex, 'tree-spruce-leaf', new THREE.Color(0.28, 0.52, 0.26), 12.0, 0.044);
  const larchWoodMat = makeWoodMat('tree-larch-wood', 9.6, 0.022);
  const larchLeafMat = makeCanopyMat(larchTex, 'tree-larch-leaf', new THREE.Color(0.76, 0.72, 0.28), 9.6, 0.056);
  const cedarWoodMat = makeWoodMat('tree-cedar-wood', 6.6, 0.018);
  const cedarLeafMat = makeCanopyMat(cedarTex, 'tree-cedar-leaf', new THREE.Color(0.46, 0.58, 0.62), 6.6, 0.042);

  const saguaroMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.02,
  });
  applyCanyonFoliageShader(saguaroMat, uniforms, 0.006, new THREE.Color(0.36, 0.50, 0.26), 'tree-saguaro', {
    normalUpBlend: 0.12,
    useInstLit: true,
    tintVariance: 0.14,
    heightScale: 5.0,
  });
  disposables.push(saguaroMat);

  const ocotilloMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
  });
  applyCanyonFoliageShader(ocotilloMat, uniforms, 0.042, new THREE.Color(0.75, 0.36, 0.18), 'tree-ocotillo', {
    normalUpBlend: 0.18,
    useInstLit: true,
    tintVariance: 0.16,
    heightScale: 3.4,
  });
  disposables.push(ocotilloMat);

  const sampleLit = (wx: number, wy: number, wz: number) =>
    worldGeo ? worldGeo.sampleMacroLighting(wx, wy, wz) : { shadowDeficit: 0.16, skyDeficit: 0.18 };

  const rng = new SeededRandom(`${path.seed}-biome-trees-v1`);
  const dummy = new THREE.Object3D();
  const stepMult = isMobileLite ? 1.8 : 1.0;

  const maxS = path.isCircuit ? path.totalLength : path.totalLength + 340;
  const chunkCount = Math.max(4, Math.round(maxS / 150));
  const chunkSpan = maxS / chunkCount;
  const chunks: TreeChunk[] = [];

  const isTrailBusy = (s: number) => {
    const ps = path.samplePath(Math.min(path.totalLength, Math.max(0, s)), 'main');
    if (ps.onBridge || ps.wallSide === 0) return true;
    const pad = path.isCircuit ? 18 : 12;
    if (path.bridges.some((br) => Math.abs(path.wrapDelta(s, br.sStart)) < pad || Math.abs(path.wrapDelta(s, br.sEnd)) < pad || (s > br.sStart - pad && s < br.sEnd + pad))) {
      return true;
    }
    if (path.jumpCrossings.some((jc) => s > jc.sTakeoff - jc.kickerLength - 14 && s < jc.sLand + 18)) return true;
    if (path.layout.tunnels.some((t) => s > t.sStart - 12 && s < t.sEnd + 12)) return true;
    if (path.layout.camps.some((c) => s > c.sStart - 8 && s < c.sEnd + 8)) return true;
    if (path.layout.fords.some((f) => Math.abs(s - f.s) < f.halfLength + 6)) return true;
    if (path.layout.trestles.some((tr) => s > tr.sStart - 8 && s < tr.sEnd + 8)) return true;
    if (path.layout.vents.some((v) => Math.abs(s - v.s) < v.radius + 5)) return true;
    if (path.layout.barricades.some((b) => Math.abs(s - b.s) < 8)) return true;
    if (path.layout.hazards.some((h) => h.kind === 'washout' && Math.abs(s - h.s) < h.length * 0.5 + 4)) return true;
    if (path.forkZones.some((fz) => Math.abs(s - fz.sSplitDecision) < 15)) return true;
    return false;
  };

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
      ) + 170;

    const nearMeshes: THREE.InstancedMesh[] = [];
    const farMeshes: THREE.InstancedMesh[] = [];
    const shadowCasters: THREE.InstancedMesh[] = [];

    const juniperEntries: TreeInstanceEntry[] = [];
    const pineEntries: TreeInstanceEntry[] = [];
    const cottonwoodEntries: TreeInstanceEntry[] = [];
    const spruceEntries: TreeInstanceEntry[] = [];
    const larchEntries: TreeInstanceEntry[] = [];
    const cedarEntries: TreeInstanceEntry[] = [];
    const saguaroEntries: TreeInstanceEntry[] = [];
    const ocotilloEntries: TreeInstanceEntry[] = [];

    const pushEntry = (
      list: TreeInstanceEntry[],
      species: TreeSpeciesKey,
      wx: number,
      wy: number,
      wz: number,
      scX: number,
      scY: number,
      scZ: number,
      sampleH: number,
      marginXZ = 0.5
    ) => {
      const rx = rng.range(-0.07, 0.07);
      const ry = rng.range(0, Math.PI * 2);
      const rz = rng.range(-0.07, 0.07);
      const b = geos.bounds[species];
      const tiltShift = Math.max(Math.abs(rx), Math.abs(rz)) * Math.max(Math.abs(b.maxY), Math.abs(b.minY)) * scY * 1.15;
      const worldRadXZ = b.radiusXZ * Math.max(scX, scZ) + tiltShift;
      if (clearance.overlapsTrack(wx, wz, worldRadXZ, wy + b.minY * scY, wy + b.maxY * scY, marginXZ)) {
        return;
      }
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(scX, scY, scZ);
      dummy.updateMatrix();
      const lit = sampleLit(wx, wy + sampleH, wz);
      list.push({
        matrix: dummy.matrix.clone(),
        shadowDeficit: lit.shadowDeficit,
        skyDeficit: lit.skyDeficit,
      });
    };

    // 1. Trail-Edge Hero Trees, Saguaros & Ocotillos (strictly outside the riding lane & grounded on real terrain!)
    const lo = Math.max(14, sStart);
    const hi = Math.min(path.isCircuit ? path.totalLength - 8 : path.totalLength - 18, sEnd);
    const trailTreeStepLo = theme.biomeId === 'alpine_gorge' ? 6.5 : 10;
    const trailTreeStepHi = theme.biomeId === 'alpine_gorge' ? 11.5 : 17;
    for (let s = lo; s < hi; s += rng.range(trailTreeStepLo, trailTreeStepHi) * stepMult) {
      if (isTrailBusy(s)) continue;
      const ps = path.samplePath(s, 'main');
      const wallSign = ps.wallSide === 1 ? -1 : 1; // -wallSign = inner cliff apron
      const onInnerWall = rng.chance(0.84) || ps.halfWidth < 3.4;
      const dSide = onInnerWall
        ? -wallSign * (ps.halfWidth + rng.range(2.2, theme.biomeId === 'alpine_gorge' ? 18.0 : 4.8))
        : wallSign * (ps.halfWidth + rng.range(1.6, 3.0));
      const wx = ps.trailPos.x + ps.right2D.x * dSide;
      const wz = ps.trailPos.z + ps.right2D.z * dSide;

      const surf = worldGeo
        ? worldGeo.sampleTerrainSurface(s, wx, ps.ledgeY + 2.0, wz, theme.biomeId === 'alpine_gorge' ? 26.0 : 14.0)
        : null;
      if (
        !surf ||
        surf.ny < (theme.biomeId === 'alpine_gorge' ? 0.42 : 0.50) ||
        surf.y < ps.ledgeY - 1.2 ||
        surf.y > ps.ledgeY + (theme.biomeId === 'alpine_gorge' ? 16.0 : 5.5)
      ) {
        continue;
      }

      const elevAboveRiver = surf.y - ps.riverY;
      const isHighRim = surf.y > 235;
      const isLowArid = elevAboveRiver > 16 && surf.y < 290;

      // Elevation-aware species selection
      const roll = rng.next();
      if (mix.alpineSpruceRate > 0.1 || mix.alpineLarchRate > 0.1) {
        // Alpine Gorge: lush forest of tall pyramidal Norway Spruce & golden-green Alpine Larch below timberline (~615m)
        if (surf.y < 615) {
          const larchShare = mix.alpineLarchRate / Math.max(0.01, mix.alpineSpruceRate + mix.alpineLarchRate);
          if (roll < larchShare) {
            const sc = rng.range(0.76, 1.30);
            pushEntry(larchEntries, 'alpine_larch', wx, surf.y - 0.22, wz, sc, sc * rng.range(0.92, 1.22), sc, 4.8, 0.55);
          } else {
            const sc = rng.range(0.72, 1.32);
            pushEntry(spruceEntries, 'alpine_spruce', wx, surf.y - 0.24, wz, sc, sc * rng.range(0.94, 1.26), sc, 5.8, 0.55);
          }
        }
      } else if (mix.himalayaCedarRate > 0.1) {
        // Himalayan Pass: stark above-treeline — sparse wind-twisted snow-dusted Deodar/Juniper only in lower sheltered gorge
        if (surf.y < 235 && roll < 0.42 * mix.himalayaCedarRate) {
          const sc = rng.range(0.68, 1.18);
          pushEntry(cedarEntries, 'himalaya_cedar', wx, surf.y - 0.18, wz, sc, sc * rng.range(0.86, 1.14), sc, 3.4, 0.50);
        }
      } else if (isHighRim && mix.ponderosaRate > 0.1 && roll < 0.34 * mix.ponderosaRate) {
        const sc = rng.range(0.75, 1.25);
        pushEntry(pineEntries, 'ponderosa', wx, surf.y - 0.18, wz, sc, sc * rng.range(0.9, 1.18), sc, 4.5, 0.45);
      } else if (isLowArid && mix.saguaroRate > 0.1 && roll < 0.28 * mix.saguaroRate) {
        const sc = rng.range(0.82, 1.32);
        pushEntry(saguaroEntries, 'saguaro', wx, surf.y - 0.10, wz, sc, sc * rng.range(0.88, 1.18), sc, 2.2, 0.45);
      } else if (mix.ocotilloRate > 0.1 && roll < 0.44 * mix.ocotilloRate && !isHighRim) {
        const sc = rng.range(0.80, 1.28);
        pushEntry(ocotilloEntries, 'ocotillo', wx, surf.y - 0.05, wz, sc, sc, sc, 1.4, 0.45);
      } else if (mix.juniperRate > 0.1 && rng.chance(0.75 * mix.juniperRate)) {
        const sc = rng.range(0.78, 1.32);
        pushEntry(juniperEntries, 'juniper', wx, surf.y - 0.15, wz, sc * rng.range(0.9, 1.2), sc, sc, 2.4, 0.45);
      }
    }

    // 2. Mid-Ground Canyon Benches, Mountain Slopes & Opposite Rim Ecology (gives massive 3D scale!)
    if (mix.benchDensity > 0.1) {
      const benchStep = (isMobileLite ? 22 : 10) / mix.benchDensity;
      const samplesPerRow = isMobileLite ? 4 : theme.biomeId === 'alpine_gorge' ? 13 : 7;
      const maxLat = theme.isColdMountain ? 440 : 165;
      const minTreeNy = theme.biomeId === 'alpine_gorge' ? 0.50 : 0.66;
      for (let s = Math.max(16, sStart); s < Math.min(maxS - 16, sEnd); s += rng.range(benchStep * 0.75, benchStep * 1.25)) {
        const dw = path.sampleExtendedDualWall(s);

        for (let k = 0; k < samplesPerRow; k++) {
          const side = k % 2 === 0 ? -1 : 1;
          // Sweep from lower valley floor (16m) out across wide mountain flanks & pastures
          const latDist = dw.riverHalfWidth + rng.range(16, maxLat);
          const wx = dw.riverCenter.x + dw.riverRight2D.x * side * latDist;
          const wz = dw.riverCenter.z + dw.riverRight2D.z * side * latDist;

          const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, wx, dw.riverY + 6.0, wz, 760.0) : null;
          if (!surf || surf.ny < minTreeNy || surf.y < dw.riverY + 4.5) continue;

          const isHigh = surf.y > 225;
          const roll = rng.next();
          if (mix.alpineSpruceRate > 0.1 || mix.alpineLarchRate > 0.1) {
            // Dense Alpine conifer forest below timberline (~610m), transitioning cleanly to bare limestone & snow above!
            if (surf.y < 610) {
              const larchShare = mix.alpineLarchRate / Math.max(0.01, mix.alpineSpruceRate + mix.alpineLarchRate);
              if (roll < larchShare) {
                const sc = rng.range(0.90, 1.55);
                pushEntry(larchEntries, 'alpine_larch', wx, surf.y - 0.26, wz, sc, sc * rng.range(0.92, 1.24), sc, 5.2, 1.2);
              } else {
                const sc = rng.range(0.88, 1.62);
                pushEntry(spruceEntries, 'alpine_spruce', wx, surf.y - 0.28, wz, sc, sc * rng.range(0.92, 1.28), sc, 6.4, 1.2);
              }
            }
          } else if (mix.himalayaCedarRate > 0.1) {
            if (surf.y < 215 && roll < 0.45 * mix.himalayaCedarRate) {
              const sc = rng.range(0.75, 1.25);
              pushEntry(cedarEntries, 'himalaya_cedar', wx, surf.y - 0.22, wz, sc, sc * rng.range(0.86, 1.15), sc, 3.6, 1.2);
            }
          } else if (isHigh && mix.ponderosaRate > 0.1 && roll < 0.48 * mix.ponderosaRate) {
            const sc = rng.range(0.85, 1.55);
            pushEntry(pineEntries, 'ponderosa', wx, surf.y - 0.25, wz, sc, sc * rng.range(0.88, 1.22), sc, 5.0, 1.2);
          } else if (!isHigh && mix.saguaroRate > 0.1 && roll < 0.24 * mix.saguaroRate) {
            const sc = rng.range(0.90, 1.45);
            pushEntry(saguaroEntries, 'saguaro', wx, surf.y - 0.12, wz, sc, sc * rng.range(0.9, 1.2), sc, 2.5, 1.2);
          } else if (mix.juniperRate > 0.1 && roll < 0.85) {
            const sc = rng.range(0.95, 1.75);
            pushEntry(juniperEntries, 'juniper', wx, surf.y - 0.20, wz, sc * rng.range(0.9, 1.25), sc, sc, 2.8, 1.2);
          }
        }
      }
    }

    // 3. Riparian River-Floor Cottonwood Oasis Groves (towering 8-13m trees shading the riverbanks!)
    if (mix.cottonwoodRate > 0.1) {
      const riverMaxS = path.isCircuit ? path.canyonLength : maxS - 18;
      const cwStep = (isMobileLite ? 38 : 22) / mix.cottonwoodRate;
      for (let s = Math.max(20, sStart); s < Math.min(riverMaxS, sEnd); s += rng.range(cwStep * 0.72, cwStep * 1.28)) {
        const dw = path.sampleExtendedDualWall(s);
        const side = rng.chance(0.5) ? -1 : 1;
        const bankDist = dw.riverHalfWidth + rng.range(4.2, 12.5);
        const wx = dw.riverCenter.x + dw.riverRight2D.x * side * bankDist;
        const wz = dw.riverCenter.z + dw.riverRight2D.z * side * bankDist;

        const surf = worldGeo ? worldGeo.sampleTerrainSurface(s, wx, dw.riverY + 2.0, wz, 14.0) : null;
        if (!surf || surf.ny < 0.62 || surf.y < dw.riverY - 0.1 || surf.y > dw.riverY + 5.8) continue;

        const sc = rng.range(0.86, 1.42);
        pushEntry(cottonwoodEntries, 'cottonwood', wx, surf.y - 0.22, wz, sc * rng.range(0.92, 1.18), sc, sc, 5.2, 1.5);
      }
    }

    const addInst = (
      baseGeo: THREE.BufferGeometry,
      mat: THREE.Material,
      entries: TreeInstanceEntry[],
      castShadow: boolean,
      lodTier: 'both' | 'near' | 'far',
      skipFarCascade = false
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
      disposables.push(instGeo);

      const inst = new THREE.InstancedMesh(instGeo, mat, entries.length);
      inst.castShadow = castShadow && lodTier !== 'far';
      if (skipFarCascade) inst.userData.skipFarCascade = true;
      if (inst.castShadow) shadowCasters.push(inst);
      inst.receiveShadow = true;
      for (let i = 0; i < entries.length; i++) inst.setMatrixAt(i, entries[i].matrix);
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();

      if (lodTier === 'near') nearMeshes.push(inst);
      else if (lodTier === 'far') {
        inst.visible = false;
        farMeshes.push(inst);
      }
      chunkGroup.add(inst);
    };

    // Utah Junipers & Rim Ponderosa Pines, dealt out between their shapes by position (trunks cast into far CSM;
    // alpha-cutout foliage cards stay in near alpha-tested shadow map)
    const addVariants = (
      variants: TreeGeoBundle[],
      woodMat: THREE.Material,
      leafMat: THREE.Material,
      entries: TreeInstanceEntry[]
    ) => {
      variants.forEach((v, vi) => {
        const mine = entries.filter((e) => {
          const m = e.matrix.elements;
          return Math.abs(Math.floor(m[12] * 7.3) + Math.floor(m[14] * 11.9)) % variants.length === vi;
        });
        addInst(v.woodGeo, woodMat, mine, true, 'near', false);
        addInst(v.foliageGeo, leafMat, mine, true, 'near', true);
        addInst(v.farFoliageGeo, leafMat, mine, false, 'far', true);
      });
    };
    addVariants(geos.juniper, juniperWoodMat, juniperLeafMat, juniperEntries);
    addVariants(geos.ponderosa, pineWoodMat, pineLeafMat, pineEntries);

    // Riparian Cottonwoods
    addInst(geos.cottonwood.woodGeo, cottonWoodMat, cottonwoodEntries, true, 'near', false);
    addInst(geos.cottonwood.foliageGeo, cottonLeafMat, cottonwoodEntries, true, 'near', true);
    addInst(geos.cottonwood.farFoliageGeo, cottonLeafMat, cottonwoodEntries, false, 'far', true);

    // Alpine Norway Spruces
    addInst(geos.alpine_spruce.woodGeo, spruceWoodMat, spruceEntries, true, 'near', false);
    addInst(geos.alpine_spruce.foliageGeo, spruceLeafMat, spruceEntries, true, 'near', true);
    addInst(geos.alpine_spruce.farFoliageGeo, spruceLeafMat, spruceEntries, false, 'far', true);

    // Golden European Alpine Larches
    addInst(geos.alpine_larch.woodGeo, larchWoodMat, larchEntries, true, 'near', false);
    addInst(geos.alpine_larch.foliageGeo, larchLeafMat, larchEntries, true, 'near', true);
    addInst(geos.alpine_larch.farFoliageGeo, larchLeafMat, larchEntries, false, 'far', true);

    // Snow-Dusted Himalayan Deodar Cedars
    addInst(geos.himalaya_cedar.woodGeo, cedarWoodMat, cedarEntries, true, 'near', false);
    addInst(geos.himalaya_cedar.foliageGeo, cedarLeafMat, cedarEntries, true, 'near', true);
    addInst(geos.himalaya_cedar.farFoliageGeo, cedarLeafMat, cedarEntries, false, 'far', true);

    // Giant Saguaros (solid geometry casts crisp CSM shadows!) & Ocotillos
    addInst(geos.saguaroNear, saguaroMat, saguaroEntries, true, 'near', false);
    addInst(geos.saguaroFar, saguaroMat, saguaroEntries, false, 'far', false);
    addInst(geos.ocotillo, ocotilloMat, ocotilloEntries, true, 'near', true);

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
          visible = dist < 920;
          wantNear = dist < 320;
          wantShadow = visible && dist < 120;
        } else {
          visible = ch.sEnd >= playerS - 180 && ch.sStart <= playerS + 880;
          wantNear = ch.sEnd >= playerS - 120 && ch.sStart <= playerS + 320;
          wantShadow = visible && ch.sEnd >= playerS - 75 && ch.sStart <= playerS + 115;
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
