// Fallen cliff block shapes (three.js-free): a few broken-rock polyhedra, each a box whose faces are tilted off
// parallel, cut by corner and edge breaks of different depths, its vertices moved by a low-frequency 3D noise
// field and one or two faces left rough as fresh fractures. Used by the fallen-block clusters in
// BiomeFormations.ts (one InstancedMesh per shape and formation chunk); tests/fallen-blocks.test.ts.

import { SeededRandom } from '../core/SeededRandom';

export type FallenShapeKind = 'block' | 'wedge' | 'slab' | 'chunk' | 'split';

/** The shapes, in variant order (the variant index an instance draws picks from this list). */
export const FALLEN_SHAPE_KINDS: readonly FallenShapeKind[] = ['block', 'wedge', 'slab', 'chunk', 'split'];

export interface FallenShapeMesh {
  /** xyz per vertex; the shape fills the box [-0.5, 0.5]^3 (touches every side of it). */
  positions: Float32Array;
  normals: Float32Array;
  /** Crevice / burial AO per vertex, 0.7-1. */
  ao: Float32Array;
  index: Uint16Array;
  /** Outward unit normals of the shape's faces before the noise (for tests). */
  faceNormals: [number, number, number][];
}

interface Plane {
  n: [number, number, number];
  d: number;
  /** Rough fracture face: its interior is pitted by a finer noise. */
  rough: boolean;
}

type V3 = [number, number, number];

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 0x8da6b343) ^ Math.imul(iy, 0xd8163841) ^ Math.imul(iz, 0xcb1ab31f) ^ Math.imul(seed, 0x165667b1)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 8) / 16777216;
}

/** Hashed-lattice value noise in [0, 1] (smoothstep blend; no periodic terms). */
function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const x00 = l(hash3(ix, iy, iz, seed), hash3(ix + 1, iy, iz, seed), ux);
  const x10 = l(hash3(ix, iy + 1, iz, seed), hash3(ix + 1, iy + 1, iz, seed), ux);
  const x01 = l(hash3(ix, iy, iz + 1, seed), hash3(ix + 1, iy, iz + 1, seed), ux);
  const x11 = l(hash3(ix, iy + 1, iz + 1, seed), hash3(ix + 1, iy + 1, iz + 1, seed), ux);
  return l(l(x00, x10, uy), l(x01, x11, uy), uz);
}

/** Vertices of the convex polyhedron the planes bound (every triple intersected, kept if inside all). */
function polyVertices(planes: Plane[]): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < planes.length; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      for (let k = j + 1; k < planes.length; k++) {
        const a = planes[i];
        const b = planes[j];
        const c = planes[k];
        const bc = cross(b.n, c.n);
        const det = dot(a.n, bc);
        if (Math.abs(det) < 1e-6) continue;
        const ca = cross(c.n, a.n);
        const ab = cross(a.n, b.n);
        const p: V3 = [
          (a.d * bc[0] + b.d * ca[0] + c.d * ab[0]) / det,
          (a.d * bc[1] + b.d * ca[1] + c.d * ab[1]) / det,
          (a.d * bc[2] + b.d * ca[2] + c.d * ab[2]) / det,
        ];
        if (planes.some((q) => dot(q.n, p) > q.d + 1e-6)) continue;
        if (out.some((o) => Math.hypot(o[0] - p[0], o[1] - p[1], o[2] - p[2]) < 1e-5)) continue;
        out.push(p);
      }
    }
  }
  return out;
}

/** Cuts the polyhedron with a plane of normal dir that removes `depth` (shape units) off its furthest point. */
function addCut(planes: Plane[], dir: V3, depth: number, rough: boolean): void {
  const n = norm(dir);
  const verts = polyVertices(planes);
  let sup = -Infinity;
  for (const v of verts) sup = Math.max(sup, dot(n, v));
  planes.push({ n, d: sup - depth, rough });
}

function tilted(rng: SeededRandom, axis: V3, tilt: number): V3 {
  return norm([axis[0] + rng.range(-tilt, tilt), axis[1] + rng.range(-tilt, tilt), axis[2] + rng.range(-tilt, tilt)]);
}

/** A corner direction (+-1, +-1, +-1) with jitter; top corners only when `top`. */
function cornerDir(rng: SeededRandom, top: boolean): V3 {
  return [rng.chance(0.5) ? 1 : -1, top ? 1 : rng.chance(0.7) ? 1 : -1, rng.chance(0.5) ? 1 : -1].map(
    (c) => c + rng.range(-0.3, 0.3)
  ) as V3;
}

/** An edge direction: two of the axes, one of them usually up. */
function edgeDir(rng: SeededRandom): V3 {
  const s1 = rng.chance(0.5) ? 1 : -1;
  const s2 = rng.chance(0.5) ? 1 : -1;
  const j = () => rng.range(-0.25, 0.25);
  switch (rng.int(0, 2)) {
    case 0:
      return [s1 + j(), 1 + j(), j()];
    case 1:
      return [j(), 1 + j(), s2 + j()];
    default:
      return [s1 + j(), j(), s2 + j()];
  }
}

function shapePlanes(kind: FallenShapeKind, rng: SeededRandom): Plane[] {
  const side = kind === 'chunk' ? 0.28 : kind === 'slab' ? 0.2 : 0.22;
  const topTilt = kind === 'chunk' ? 0.22 : kind === 'slab' ? 0.06 : 0.14;
  const planes: Plane[] = [
    // Bottom stays near level (the block is seated on it), the rest lean off parallel
    { n: tilted(rng, [0, -1, 0], 0.03), d: 0.5, rough: false },
    { n: tilted(rng, [0, 1, 0], topTilt), d: 0.5, rough: false },
    { n: tilted(rng, [1, 0, 0], side), d: 0.5, rough: false },
    { n: tilted(rng, [-1, 0, 0], side), d: 0.5, rough: false },
    { n: tilted(rng, [0, 0, 1], side), d: 0.5, rough: false },
    { n: tilted(rng, [0, 0, -1], side), d: 0.5, rough: false },
  ];
  // The fresh break: one side face (two on chunks) left rough
  const roughSide = 2 + rng.int(0, 3);
  planes[roughSide].rough = true;
  if (kind === 'chunk') planes[1].rough = true;
  switch (kind) {
    case 'block':
      for (let i = 0; i < 4; i++) addCut(planes, cornerDir(rng, i < 2), i === 0 ? rng.range(0.25, 0.4) : rng.range(0.05, 0.3), false);
      for (let i = 0; i < 2; i++) addCut(planes, edgeDir(rng), rng.range(0.05, 0.16), false);
      break;
    case 'wedge': {
      // The top falls steeply to one side: a wedge about half as thick at its low side
      const a = rng.range(0.5, 0.65);
      const ax = rng.chance(0.5);
      const s = rng.chance(0.5) ? 1 : -1;
      planes[1].n = norm(ax ? [s * Math.sin(a), Math.cos(a), rng.range(-0.08, 0.08)] : [rng.range(-0.08, 0.08), Math.cos(a), s * Math.sin(a)]);
      planes[1].d = 0.5 * Math.cos(a) * 0.95;
      planes[1].rough = true;
      for (let i = 0; i < 2; i++) addCut(planes, cornerDir(rng, false), rng.range(0.06, 0.2), false);
      addCut(planes, edgeDir(rng), rng.range(0.04, 0.1), false);
      break;
    }
    case 'slab':
      // Flat bedding faces, trapezoid outline, top corners knocked well off
      for (let i = 0; i < 2; i++) addCut(planes, cornerDir(rng, true), rng.range(0.18, 0.32), false);
      addCut(planes, cornerDir(rng, false), rng.range(0.06, 0.14), false);
      addCut(planes, [rng.chance(0.5) ? 1 : -1, 0, rng.chance(0.5) ? 1 : -1], rng.range(0.1, 0.2), true);
      break;
    case 'chunk':
      for (let i = 0; i < 4; i++) addCut(planes, cornerDir(rng, i < 2), rng.range(0.08, 0.3), false);
      for (let i = 0; i < 2; i++) addCut(planes, edgeDir(rng), rng.range(0.06, 0.16), false);
      break;
    case 'split': {
      // Split down a joint on the diagonal: a five-sided prism in plan, the split face rough
      const a = (rng.int(0, 3) + 0.5) * (Math.PI / 2) + rng.range(-0.3, 0.3);
      addCut(planes, [Math.cos(a), rng.range(-0.12, 0.12), Math.sin(a)], rng.range(0.3, 0.42), true);
      for (let i = 0; i < 3; i++) addCut(planes, cornerDir(rng, i < 2), rng.range(0.06, 0.24), false);
      addCut(planes, edgeDir(rng), rng.range(0.05, 0.12), false);
      break;
    }
  }
  return planes;
}

/**
 * Builds one shape. `detail` 2 for near meshes (each face edge split in 2, two rings to its centre, rough faces
 * 3 and 3), 1 for far meshes (a fan per face). Deterministic for (kind, seed, detail); faces share positions
 * along their edges (watertight), normals are smooth inside a face and break at its edges (softened a quarter of
 * the way toward the neighbour, a worn arris).
 */
export function buildFallenShape(kind: FallenShapeKind, seed: number, detail: 1 | 2): FallenShapeMesh {
  // A draw whose cuts leave a sliver edge or a vertex closer than 3 cm (unit block) to another is drawn again
  let planes: Plane[] = [];
  let verts: V3[] = [];
  for (let attempt = 0; attempt < 24; attempt++) {
    planes = shapePlanes(kind, new SeededRandom(`fallen-shape-${kind}-${seed}${attempt ? `-${attempt}` : ''}`));
    verts = polyVertices(planes);
    let minGap = Infinity;
    for (let i = 0; i < verts.length; i++) for (let j = i + 1; j < verts.length; j++) {
      minGap = Math.min(minGap, Math.hypot(verts[i][0] - verts[j][0], verts[i][1] - verts[j][1], verts[i][2] - verts[j][2]));
    }
    const facesOk = planes.every((pl) => verts.filter((v) => Math.abs(dot(pl.n, v) - pl.d) < 1e-5).length !== 1 && verts.filter((v) => Math.abs(dot(pl.n, v) - pl.d) < 1e-5).length !== 2);
    if (minGap > 0.03 && facesOk) break;
  }
  // Fit the polyhedron to the unit box (non-uniform scale keeps faces planar)
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], v[a]);
    hi[a] = Math.max(hi[a], v[a]);
  }
  const fit = (v: V3): V3 => [0, 1, 2].map((a) => (v[a] - lo[a]) / (hi[a] - lo[a]) - 0.5) as V3;
  const nSeed = (seed * 7919 + kind.length * 131) | 0;
  // Two octaves: broad bulges and hollows (~0.8 of the block) and a finer knobbliness
  const field = (p: V3, axis: number): number => {
    const o = axis * 7.3;
    return (
      (noise3(p[0] * 1.3 + o, p[1] * 1.3, p[2] * 1.3 - o, nSeed + axis) - 0.5) * 2 * 0.075 +
      (noise3(p[0] * 3.1 - o, p[1] * 3.1 + o, p[2] * 3.1, nSeed + 5 + axis) - 0.5) * 2 * 0.025
    );
  };
  const displace = (p: V3): V3 => [p[0] + field(p, 0), p[1] + field(p, 1) * 0.7, p[2] + field(p, 2)];

  const pos: number[] = [];
  const nor: number[] = [];
  const ao: number[] = [];
  const idx: number[] = [];
  const faceNormals: V3[] = [];
  /** Per vertex: the face it belongs to and whether it lies on the face's outline. */
  const vFace: number[] = [];
  const vEdge: boolean[] = [];

  for (const pl of planes) {
    const on = verts.filter((v) => Math.abs(dot(pl.n, v) - pl.d) < 1e-5);
    if (on.length < 3) continue;
    // Fitted outline, ordered round its centroid
    const fv = on.map(fit);
    const c: V3 = [0, 0, 0];
    for (const v of fv) for (let a = 0; a < 3; a++) c[a] += v[a] / fv.length;
    // Face normal after the fit: inverse-transpose of the scale
    const fn = norm([pl.n[0] * (hi[0] - lo[0]), pl.n[1] * (hi[1] - lo[1]), pl.n[2] * (hi[2] - lo[2])]);
    const u = norm(cross(Math.abs(fn[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], fn));
    const w = cross(fn, u);
    fv.sort((p, q) => {
      const ap = Math.atan2(dot([p[0] - c[0], p[1] - c[1], p[2] - c[2]], w), dot([p[0] - c[0], p[1] - c[1], p[2] - c[2]], u));
      const aq = Math.atan2(dot([q[0] - c[0], q[1] - c[1], q[2] - c[2]], w), dot([q[0] - c[0], q[1] - c[1], q[2] - c[2]], u));
      return ap - aq;
    });
    const face = faceNormals.length;
    faceNormals.push(fn);
    const nSeg = detail === 2 ? 2 : 1;
    const rings = detail === 2 ? (pl.rough ? 3 : 2) : 1;
    // Outline points: each edge split in nSeg (the same points as the neighbour face's, so seams close)
    const outline: V3[] = [];
    for (let e = 0; e < fv.length; e++) {
      const a = fv[e];
      const b = fv[(e + 1) % fv.length];
      for (let k = 0; k < nSeg; k++) {
        const t = k / nSeg;
        outline.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      }
    }
    const base = pos.length / 3;
    const m = outline.length;
    const roughSeed = nSeed + 17 + face * 3;
    const push = (p: V3, ring: number) => {
      // ring = 0 at the centre, rings at the outline
      let q = displace(p);
      if (pl.rough && ring < rings) {
        // Fresh fracture: pitted and stepped inside the face, flush at its outline
        const inner = 1 - ring / rings;
        // (a shallow conchoidal dish plus pits and steps)
        const r =
          (noise3(p[0] * 5.3, p[1] * 5.3, p[2] * 5.3, roughSeed) - 0.5) * 0.12 +
          (noise3(p[0] * 2.4 + 9.1, p[1] * 2.4, p[2] * 2.4, roughSeed + 1) - 0.5) * 0.1 -
          0.04;
        q = [q[0] + fn[0] * r * inner, q[1] + fn[1] * r * inner, q[2] + fn[2] * r * inner];
      }
      pos.push(q[0], q[1], q[2]);
      nor.push(0, 0, 0);
      ao.push(0);
      vFace.push(face);
      vEdge.push(ring === rings);
    };
    push(c, 0);
    for (let r = 1; r <= rings; r++) {
      const t = r / rings;
      for (let k = 0; k < m; k++) {
        const o = outline[k];
        push([c[0] + (o[0] - c[0]) * t, c[1] + (o[1] - c[1]) * t, c[2] + (o[2] - c[2]) * t], r);
      }
    }
    const ringStart = (r: number) => (r === 0 ? base : base + 1 + (r - 1) * m);
    for (let k = 0; k < m; k++) idx.push(base, ringStart(1) + k, ringStart(1) + ((k + 1) % m));
    for (let r = 1; r < rings; r++) {
      const a0 = ringStart(r);
      const b0 = ringStart(r + 1);
      for (let k = 0; k < m; k++) {
        const k1 = (k + 1) % m;
        idx.push(a0 + k, b0 + k, b0 + k1, a0 + k, b0 + k1, a0 + k1);
      }
    }
  }

  // Winding: the outline is sorted counter-clockwise about the outward normal (w = n x u), so (centre, k, k + 1)
  // and the ring quads above already face outward

  // Refit to the unit box after the noise, so instance scale = edge lengths and seating sees a unit block
  const lo2: V3 = [Infinity, Infinity, Infinity];
  const hi2: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) {
    lo2[a] = Math.min(lo2[a], pos[i + a]);
    hi2[a] = Math.max(hi2[a], pos[i + a]);
  }
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) pos[i + a] = (pos[i + a] - lo2[a]) / (hi2[a] - lo2[a]) - 0.5;

  // Smooth normals inside each face (area weighted)
  for (let t = 0; t < idx.length; t += 3) {
    const [ia, ib, ic] = [idx[t], idx[t + 1], idx[t + 2]];
    const e1: V3 = [pos[ib * 3] - pos[ia * 3], pos[ib * 3 + 1] - pos[ia * 3 + 1], pos[ib * 3 + 2] - pos[ia * 3 + 2]];
    const e2: V3 = [pos[ic * 3] - pos[ia * 3], pos[ic * 3 + 1] - pos[ia * 3 + 1], pos[ic * 3 + 2] - pos[ia * 3 + 2]];
    const cn = cross(e1, e2);
    for (const v of [ia, ib, ic]) for (let a = 0; a < 3; a++) nor[v * 3 + a] += cn[a];
  }
  for (let v = 0; v < nor.length / 3; v++) {
    const n = norm([nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]]);
    nor[v * 3] = n[0];
    nor[v * 3 + 1] = n[1];
    nor[v * 3 + 2] = n[2];
  }
  // Worn arrises: an outline vertex leans a quarter of the way toward the mean of every face meeting there
  const key = (v: number) => `${Math.round(pos[v * 3] * 1e4)},${Math.round(pos[v * 3 + 1] * 1e4)},${Math.round(pos[v * 3 + 2] * 1e4)}`;
  const groups = new Map<string, number[]>();
  for (let v = 0; v < vEdge.length; v++) {
    if (!vEdge[v]) continue;
    const k = key(v);
    const g = groups.get(k);
    if (g) g.push(v);
    else groups.set(k, [v]);
  }
  const softened = nor.slice();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const mean: V3 = [0, 0, 0];
    for (const v of g) for (let a = 0; a < 3; a++) mean[a] += nor[v * 3 + a];
    const mn = norm(mean);
    for (const v of g) {
      const n = norm([nor[v * 3] * 0.75 + mn[0] * 0.25, nor[v * 3 + 1] * 0.75 + mn[1] * 0.25, nor[v * 3 + 2] * 0.75 + mn[2] * 0.25]);
      softened[v * 3] = n[0];
      softened[v * 3 + 1] = n[1];
      softened[v * 3 + 2] = n[2];
    }
  }
  // AO: darker toward the buried base and on the arrises' undersides, lighter on top
  for (let v = 0; v < ao.length; v++) {
    const y = pos[v * 3 + 1];
    ao[v] = Math.min(1, 0.74 + 0.22 * (y + 0.5) + 0.06 * Math.max(0, softened[v * 3 + 1]));
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(softened),
    ao: new Float32Array(ao),
    index: new Uint16Array(idx),
    faceNormals,
  };
}
