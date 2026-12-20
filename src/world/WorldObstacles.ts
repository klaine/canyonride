import * as THREE from 'three';

export interface ObstacleHit {
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface TerrainChunkColliderData {
  sStart: number;
  sEnd: number;
  numRows: number;
  totalCols: number;
  minX?: number;
  maxX?: number;
  minZ?: number;
  maxZ?: number;
  positions: Float32Array;
}

export interface BoulderChunkColliderData {
  sStart: number;
  sEnd: number;
  entries: { variantIdx: number; matrix: THREE.Matrix4 }[];
}

export interface SolidStructureColliderData {
  sStart: number;
  sEnd: number;
  object: THREE.Object3D;
}

interface TerrainTile {
  box: THREE.Box3;
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

interface IndexedTerrainChunk {
  sStart: number;
  sEnd: number;
  numRows: number;
  totalCols: number;
  positions: Float32Array;
  box: THREE.Box3;
  tiles: TerrainTile[];
}

interface IndexedBoulder {
  variantIdx: number;
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  matrix: THREE.Matrix4;
  invMatrix: THREE.Matrix4;
}

interface IndexedBoulderChunk {
  sStart: number;
  sEnd: number;
  box: THREE.Box3;
  boulders: IndexedBoulder[];
}

interface IndexedRockVariant {
  posAttr: THREE.BufferAttribute;
  index: THREE.BufferAttribute | null;
  localRadius: number;
  localCenter: THREE.Vector3;
}

interface IndexedStructureMesh {
  sStart: number;
  sEnd: number;
  box: THREE.Box3;
  mesh: THREE.Mesh;
  /** The mesh and its ancestors up to the registered structure root: any of them can switch the collider off. */
  gates: THREE.Object3D[];
  invMatrix: THREE.Matrix4;
  isInstanced: boolean;
  /** Local-space AABBs of consecutive triangle runs (6 floats per group); null for small or instanced meshes. */
  groupBoxes: Float32Array | null;
  /** Position attribute version the boxes were built from; a mismatch means vertices moved (collapsing deck) and the boxes are rebuilt in place. */
  groupVersion: number;
}

const GROUP_MIN_TRIANGLES = 256;
const GROUP_TRIANGLES = 32;

/** Local AABB per run of GROUP_TRIANGLES triangles, so a ray only walks the runs it can actually touch. */
function buildGroupBoxes(geo: THREE.BufferGeometry, reuse: Float32Array | null = null): Float32Array | null {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos) return null;
  const idx = geo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  if (triCount <= GROUP_MIN_TRIANGLES) return null;
  const groups = Math.ceil(triCount / GROUP_TRIANGLES);
  const out = reuse !== null && reuse.length === groups * 6 ? reuse : new Float32Array(groups * 6);
  const pad = 1e-3;
  for (let g = 0; g < groups; g++) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const tEnd = Math.min(triCount, (g + 1) * GROUP_TRIANGLES);
    for (let t = g * GROUP_TRIANGLES; t < tEnd; t++) {
      for (let k = 0; k < 3; k++) {
        const v = idx ? idx.getX(t * 3 + k) : t * 3 + k;
        const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
    }
    out[g * 6] = x0 - pad;
    out[g * 6 + 1] = y0 - pad;
    out[g * 6 + 2] = z0 - pad;
    out[g * 6 + 3] = x1 + pad;
    out[g * 6 + 4] = y1 + pad;
    out[g * 6 + 5] = z1 + pad;
  }
  return out;
}

/** Slab test of a ray (0 <= t <= tLimit) against one packed box; true when it may touch. */
export function rayTouchesPackedBox(
  boxes: Float32Array,
  o: number,
  ox: number, oy: number, oz: number,
  ix: number, iy: number, iz: number,
  tLimit = Infinity
): boolean {
  let tmin = 0;
  let tmax = tLimit;
  let a = (boxes[o] - ox) * ix;
  let b = (boxes[o + 3] - ox) * ix;
  if (a > b) { const t = a; a = b; b = t; }
  if (a > tmin) tmin = a;
  if (b < tmax) tmax = b;
  a = (boxes[o + 1] - oy) * iy;
  b = (boxes[o + 4] - oy) * iy;
  if (a > b) { const t = a; a = b; b = t; }
  if (a > tmin) tmin = a;
  if (b < tmax) tmax = b;
  a = (boxes[o + 2] - oz) * iz;
  b = (boxes[o + 5] - oz) * iz;
  if (a > b) { const t = a; a = b; b = t; }
  if (a > tmin) tmin = a;
  if (b < tmax) tmax = b;
  // NaN (0 * Infinity on a slab edge) makes every comparison false, which keeps the group: safe side.
  return !(tmin > tmax);
}

/**
 * Set `object.userData[COLLIDER_OFF] = true` on a structure (or a group inside it) that gameplay has removed,
 * e.g. a breached barricade. Ray casts deliberately ignore `Object3D.visible`: that flag belongs to the renderer
 * (distance culling, per-viewport culling in split-screen, tunnel roofs hidden for the side & top cameras), and
 * what a bullet hits must not depend on which camera drew last.
 */
export const COLLIDER_OFF = 'colliderOff';

const TILE_ROWS = 8;
const TILE_COLS = 16;

/**
 * High-speed spatial raycaster across all solid canyon obstacles:
 * - Tiled AABB terrain chunks (cliffs, drop ledges, canyon corners, trail bed, riverbanks)
 * - Exact sculpted boulder meshes (canyon outcrops, parapets, river megaboulders) via world-sphere broadphase
 * - Solid world structures (bridges, stone arches, kicker ramps, drop lips, timber gates & warning posts)
 *
 * Soft vegetation (grass, sagebrush, agave, willows) and bridge cloth pennants are intentionally excluded
 * so bullets stop strictly on hard rock, terrain, and timber/steel obstacles.
 */
export class WorldObstacleIndex {
  private readonly terrainChunks: IndexedTerrainChunk[] = [];
  private readonly rockVariants: IndexedRockVariant[] = [];
  private readonly boulderChunks: IndexedBoulderChunk[] = [];
  private readonly structures: IndexedStructureMesh[] = [];
  private readonly spatialOnly: boolean;

  // Scratch objects (zero per-ray heap allocation on hot paths)
  private readonly tmpRay = new THREE.Ray();
  private readonly tmpLocalRay = new THREE.Ray();
  private readonly tmpBoxHit = new THREE.Vector3();
  private readonly tmpTriHit = new THREE.Vector3();
  private readonly tmpWorldHit = new THREE.Vector3();
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpAB = new THREE.Vector3();
  private readonly tmpAC = new THREE.Vector3();
  private readonly tmpNorm = new THREE.Vector3();
  private readonly tmpLocalOrigin = new THREE.Vector3();
  private readonly tmpLocalEnd = new THREE.Vector3();
  private readonly tmpLosDir = new THREE.Vector3();
  private readonly meshRaycaster = new THREE.Raycaster();
  private readonly meshHits: THREE.Intersection[] = [];
  private hitDistance = 0;
  private readonly hitPoint = new THREE.Vector3();
  private readonly hitNormal = new THREE.Vector3();

  constructor(
    terrainData: TerrainChunkColliderData[],
    rockVariantGeos: THREE.BufferGeometry[],
    boulderChunksData: BoulderChunkColliderData[],
    structureObjects: SolidStructureColliderData[],
    spatialOnly = false
  ) {
    this.spatialOnly = spatialOnly;
    this.buildTerrainIndex(terrainData);
    this.buildBoulderIndex(rockVariantGeos, boulderChunksData);
    this.buildStructureIndex(structureObjects);
  }

  private buildTerrainIndex(terrainData: TerrainChunkColliderData[]): void {
    for (const ch of terrainData) {
      const { numRows, totalCols, positions } = ch;
      const chunkBox = new THREE.Box3();
      const tiles: TerrainTile[] = [];

      for (let r0 = 0; r0 < numRows - 1; r0 += TILE_ROWS) {
        const r1 = Math.min(numRows - 1, r0 + TILE_ROWS);
        for (let c0 = 0; c0 < totalCols - 1; c0 += TILE_COLS) {
          const c1 = Math.min(totalCols - 1, c0 + TILE_COLS);
          let minX = Infinity;
          let minY = Infinity;
          let minZ = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let maxZ = -Infinity;

          for (let r = r0; r <= r1; r++) {
            const rowBase = r * totalCols;
            for (let c = c0; c <= c1; c++) {
              const i3 = (rowBase + c) * 3;
              const x = positions[i3];
              const y = positions[i3 + 1];
              const z = positions[i3 + 2];
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (z < minZ) minZ = z;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
              if (z > maxZ) maxZ = z;
            }
          }

          const tileBox = new THREE.Box3(
            new THREE.Vector3(minX - 0.05, minY - 0.05, minZ - 0.05),
            new THREE.Vector3(maxX + 0.05, maxY + 0.05, maxZ + 0.05)
          );
          chunkBox.union(tileBox);
          tiles.push({ box: tileBox, r0, r1, c0, c1 });
        }
      }

      this.terrainChunks.push({
        sStart: ch.sStart,
        sEnd: ch.sEnd,
        numRows,
        totalCols,
        positions,
        box: chunkBox,
        tiles,
      });
    }
  }

  private buildBoulderIndex(
    rockVariantGeos: THREE.BufferGeometry[],
    boulderChunksData: BoulderChunkColliderData[]
  ): void {
    for (const geo of rockVariantGeos) {
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const bs = geo.boundingSphere!;
      this.rockVariants.push({
        posAttr: geo.attributes.position as THREE.BufferAttribute,
        index: geo.index,
        localRadius: bs.radius,
        localCenter: bs.center.clone(),
      });
    }

    const tmpCenter = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const sphereVec = new THREE.Vector3();

    for (const ch of boulderChunksData) {
      if (ch.entries.length === 0) continue;
      const chunkBox = new THREE.Box3();
      const boulders: IndexedBoulder[] = [];

      for (const entry of ch.entries) {
        const variant = this.rockVariants[entry.variantIdx];
        if (!variant) continue;
        entry.matrix.decompose(tmpPos, tmpQuat, tmpScale);
        const maxScale = Math.max(Math.abs(tmpScale.x), Math.abs(tmpScale.y), Math.abs(tmpScale.z));
        tmpCenter.copy(variant.localCenter).applyMatrix4(entry.matrix);
        const radius = variant.localRadius * maxScale + 0.05;

        sphereVec.set(radius, radius, radius);
        chunkBox.expandByPoint(tmpCenter.clone().sub(sphereVec));
        chunkBox.expandByPoint(tmpCenter.clone().add(sphereVec));

        boulders.push({
          variantIdx: entry.variantIdx,
          cx: tmpCenter.x,
          cy: tmpCenter.y,
          cz: tmpCenter.z,
          radius,
          matrix: entry.matrix.clone(),
          invMatrix: entry.matrix.clone().invert(),
        });
      }

      if (boulders.length > 0) {
        this.boulderChunks.push({
          sStart: ch.sStart,
          sEnd: ch.sEnd,
          box: chunkBox,
          boulders,
        });
      }
    }
  }

  private buildStructureIndex(structureObjects: SolidStructureColliderData[]): void {
    for (const item of structureObjects) {
      item.object.updateMatrixWorld(true);
      item.object.traverse((child) => {
        if (child.userData?.nonBlocking) return;
        if (!(child instanceof THREE.Mesh)) return;
        if (!child.geometry) return;
        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        if (!child.geometry.boundingSphere) child.geometry.computeBoundingSphere();
        if (child instanceof THREE.InstancedMesh) {
          child.computeBoundingBox();
          child.computeBoundingSphere();
        }
        const box = new THREE.Box3().setFromObject(child);
        if (box.isEmpty()) return;
        box.expandByScalar(0.04);
        const gates: THREE.Object3D[] = [];
        for (let node: THREE.Object3D | null = child; node; node = node.parent) {
          gates.push(node);
          if (node === item.object) break;
        }
        this.structures.push({
          sStart: item.sStart,
          sEnd: item.sEnd,
          box,
          mesh: child,
          gates,
          invMatrix: child.matrixWorld.clone().invert(),
          isInstanced: child instanceof THREE.InstancedMesh,
          groupBoxes: child instanceof THREE.InstancedMesh ? null : buildGroupBoxes(child.geometry),
          groupVersion: (child.geometry.attributes.position as THREE.BufferAttribute | undefined)?.version ?? 0,
        });
      });
    }
  }

  private rayHitsBoxWithin(box: THREE.Box3, origin: THREE.Vector3, maxDistSq: number): boolean {
    if (box.containsPoint(origin)) return true;
    const hit = this.tmpRay.intersectBox(box, this.tmpBoxHit);
    return hit !== null && hit.distanceToSquared(origin) < maxDistSq;
  }

  private castCore(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    refS: number,
    minDist: number,
    anyHitOnly: boolean
  ): boolean {
    if (maxDist <= minDist) return false;

    this.tmpRay.origin.copy(origin);
    this.tmpRay.direction.copy(dir);

    let bestDist = maxDist;
    let found = false;
    let hitX = 0;
    let hitY = 0;
    let hitZ = 0;
    let normX = 0;
    let normY = 1;
    let normZ = 0;

    const sMin = refS - maxDist - 45;
    const sMax = refS + maxDist + 45;

    // 1. Tiled Canyon Terrain & Cliff Chunks (backfaceCulling=false so overhangs/corners always block)
    for (let ci = 0; ci < this.terrainChunks.length; ci++) {
      const ch = this.terrainChunks[ci];
      if (!this.spatialOnly && (ch.sEnd < sMin || ch.sStart > sMax)) continue;
      if (!this.rayHitsBoxWithin(ch.box, origin, bestDist * bestDist)) continue;

      const pos = ch.positions;
      const cols = ch.totalCols;
      const tiles = ch.tiles;

      for (let ti = 0; ti < tiles.length; ti++) {
        const tile = tiles[ti];
        if (!this.rayHitsBoxWithin(tile.box, origin, bestDist * bestDist)) continue;

        for (let r = tile.r0; r < tile.r1; r++) {
          const r0 = r * cols;
          const r1 = (r + 1) * cols;
          for (let c = tile.c0; c < tile.c1; c++) {
            const a3 = (r0 + c) * 3;
            const b3 = (r0 + c + 1) * 3;
            const d3 = (r1 + c) * 3;
            const e3 = (r1 + c + 1) * 3;

            this.tmpA.set(pos[a3], pos[a3 + 1], pos[a3 + 2]);
            this.tmpB.set(pos[b3], pos[b3 + 1], pos[b3 + 2]);
            this.tmpC.set(pos[d3], pos[d3 + 1], pos[d3 + 2]);

            if (this.tmpRay.intersectTriangle(this.tmpA, this.tmpB, this.tmpC, false, this.tmpTriHit)) {
              const d = this.tmpTriHit.distanceTo(origin);
              if (d >= minDist && d < bestDist) {
                bestDist = d;
                found = true;
                hitX = this.tmpTriHit.x;
                hitY = this.tmpTriHit.y;
                hitZ = this.tmpTriHit.z;
                this.tmpAB.subVectors(this.tmpB, this.tmpA);
                this.tmpAC.subVectors(this.tmpC, this.tmpA);
                this.tmpNorm.crossVectors(this.tmpAB, this.tmpAC).normalize();
                if (this.tmpNorm.dot(dir) > 0) this.tmpNorm.negate();
                normX = this.tmpNorm.x;
                normY = this.tmpNorm.y;
                normZ = this.tmpNorm.z;
                if (anyHitOnly) {
                  return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
                }
              }
            }

            // Second triangle of quad: (b, e, d)
            this.tmpA.set(pos[e3], pos[e3 + 1], pos[e3 + 2]);
            if (this.tmpRay.intersectTriangle(this.tmpB, this.tmpA, this.tmpC, false, this.tmpTriHit)) {
              const d = this.tmpTriHit.distanceTo(origin);
              if (d >= minDist && d < bestDist) {
                bestDist = d;
                found = true;
                hitX = this.tmpTriHit.x;
                hitY = this.tmpTriHit.y;
                hitZ = this.tmpTriHit.z;
                this.tmpAB.subVectors(this.tmpA, this.tmpB);
                this.tmpAC.subVectors(this.tmpC, this.tmpB);
                this.tmpNorm.crossVectors(this.tmpAB, this.tmpAC).normalize();
                if (this.tmpNorm.dot(dir) > 0) this.tmpNorm.negate();
                normX = this.tmpNorm.x;
                normY = this.tmpNorm.y;
                normZ = this.tmpNorm.z;
                if (anyHitOnly) {
                  return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
                }
              }
            }
          }
        }
      }
    }

    // 2. Sculpted Canyon & River Boulders (world-sphere broadphase -> exact local-space triangle intersection)
    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    const dx = dir.x;
    const dy = dir.y;
    const dz = dir.z;

    for (let bi = 0; bi < this.boulderChunks.length; bi++) {
      const bch = this.boulderChunks[bi];
      if (!this.spatialOnly && (bch.sEnd < sMin || bch.sStart > sMax)) continue;
      if (!this.rayHitsBoxWithin(bch.box, origin, bestDist * bestDist)) continue;

      const list = bch.boulders;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        const rx = b.cx - ox;
        const ry = b.cy - oy;
        const rz = b.cz - oz;
        const proj = rx * dx + ry * dy + rz * dz;
        if (proj + b.radius < minDist || proj - b.radius > bestDist) continue;
        const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
        if (perpSq > b.radius * b.radius) continue;

        // Transform ray into boulder local space for exact sculpted fracture silhouette test
        this.tmpLocalOrigin.copy(origin).applyMatrix4(b.invMatrix);
        this.tmpLocalEnd.copy(origin).addScaledVector(dir, bestDist).applyMatrix4(b.invMatrix);
        this.tmpLocalRay.origin.copy(this.tmpLocalOrigin);
        this.tmpLocalRay.direction.subVectors(this.tmpLocalEnd, this.tmpLocalOrigin).normalize();

        const rv = this.rockVariants[b.variantIdx];
        const posAttr = rv.posAttr;
        const idxAttr = rv.index;
        const triCount = idxAttr ? idxAttr.count / 3 : posAttr.count / 3;

        for (let t = 0; t < triCount; t++) {
          const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

          this.tmpA.fromBufferAttribute(posAttr, i0);
          this.tmpB.fromBufferAttribute(posAttr, i1);
          this.tmpC.fromBufferAttribute(posAttr, i2);

          if (this.tmpLocalRay.intersectTriangle(this.tmpA, this.tmpB, this.tmpC, false, this.tmpTriHit)) {
            this.tmpWorldHit.copy(this.tmpTriHit).applyMatrix4(b.matrix);
            const along =
              (this.tmpWorldHit.x - ox) * dx +
              (this.tmpWorldHit.y - oy) * dy +
              (this.tmpWorldHit.z - oz) * dz;
            if (along >= minDist && along < bestDist) {
              bestDist = along;
              found = true;
              hitX = this.tmpWorldHit.x;
              hitY = this.tmpWorldHit.y;
              hitZ = this.tmpWorldHit.z;
              // Compute outward normal from boulder center to hit point (clean for impact particles)
              this.tmpNorm.set(hitX - b.cx, hitY - b.cy, hitZ - b.cz).normalize();
              if (this.tmpNorm.dot(dir) > 0) this.tmpNorm.negate();
              normX = this.tmpNorm.x;
              normY = this.tmpNorm.y;
              normZ = this.tmpNorm.z;
              if (anyHitOnly) {
                return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
              }
            }
          }
        }
      }
    }

    // 3. Solid Canyon Structures (bridges, stone arches, kicker ramps, drop lips, timber gates & warning posts)
    // Tested with backfaceCulling=false so every solid wall, ramp, deck & arch blocks from every direction.
    if (this.structures.length > 0) {
      this.meshRaycaster.set(origin, dir);
      this.meshRaycaster.near = minDist;

      for (let i = 0; i < this.structures.length; i++) {
        const st = this.structures[i];
        if (!this.spatialOnly && (st.sEnd < sMin || st.sStart > sMax)) continue;
        let switchedOff = false;
        for (let g = 0; g < st.gates.length; g++) {
          if (st.gates[g].userData[COLLIDER_OFF] === true) {
            switchedOff = true;
            break;
          }
        }
        if (switchedOff) continue;
        if (!this.rayHitsBoxWithin(st.box, origin, bestDist * bestDist)) continue;

        if (st.isInstanced) {
          this.meshRaycaster.far = bestDist;
          const hits = this.meshHits;
          hits.length = 0;
          this.meshRaycaster.intersectObject(st.mesh, false, hits);
          if (hits.length > 0) {
            const h0 = hits[0];
            if (h0.distance >= minDist && h0.distance < bestDist) {
              bestDist = h0.distance;
              found = true;
              hitX = h0.point.x;
              hitY = h0.point.y;
              hitZ = h0.point.z;
              if (h0.face) {
                this.tmpNorm.copy(h0.face.normal).transformDirection(st.mesh.matrixWorld);
                if (this.tmpNorm.dot(dir) > 0) this.tmpNorm.negate();
                normX = this.tmpNorm.x;
                normY = this.tmpNorm.y;
                normZ = this.tmpNorm.z;
              } else {
                normX = -dx;
                normY = -dy;
                normZ = -dz;
              }
              if (anyHitOnly) {
                return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
              }
            }
          }
          continue;
        }

        const geo = st.mesh.geometry;
        const posAttr = geo.attributes.position as THREE.BufferAttribute | undefined;
        if (!posAttr) continue;
        const idxAttr = geo.index;
        const triCount = idxAttr ? idxAttr.count / 3 : posAttr.count / 3;

        this.tmpLocalOrigin.copy(origin).applyMatrix4(st.invMatrix);
        this.tmpLocalEnd.copy(origin).addScaledVector(dir, bestDist).applyMatrix4(st.invMatrix);
        this.tmpLocalRay.origin.copy(this.tmpLocalOrigin);
        this.tmpLocalRay.direction.subVectors(this.tmpLocalEnd, this.tmpLocalOrigin);
        // Groups past the segment's end cannot hold a closer hit: short camera rays skip most of a big mesh.
        const localLen = this.tmpLocalRay.direction.length() * 1.001 + 1e-4;
        this.tmpLocalRay.direction.normalize();

        if (st.groupBoxes !== null && posAttr.version !== st.groupVersion) {
          // Falling planks: one O(n) refresh per changed version is far cheaper than walking every triangle per ray.
          st.groupBoxes = buildGroupBoxes(geo, st.groupBoxes);
          st.groupVersion = posAttr.version;
        }
        const boxes = st.groupBoxes;
        const lo = this.tmpLocalRay.origin;
        const ld = this.tmpLocalRay.direction;
        const ix = 1 / ld.x;
        const iy = 1 / ld.y;
        const iz = 1 / ld.z;

        for (let t = 0; t < triCount; t++) {
          if (boxes !== null && t % GROUP_TRIANGLES === 0) {
            const g = t / GROUP_TRIANGLES;
            if (!rayTouchesPackedBox(boxes, g * 6, lo.x, lo.y, lo.z, ix, iy, iz, localLen)) {
              t += GROUP_TRIANGLES - 1;
              continue;
            }
          }
          const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

          this.tmpA.fromBufferAttribute(posAttr, i0);
          this.tmpB.fromBufferAttribute(posAttr, i1);
          this.tmpC.fromBufferAttribute(posAttr, i2);

          if (this.tmpLocalRay.intersectTriangle(this.tmpA, this.tmpB, this.tmpC, false, this.tmpTriHit)) {
            this.tmpWorldHit.copy(this.tmpTriHit).applyMatrix4(st.mesh.matrixWorld);
            const along =
              (this.tmpWorldHit.x - ox) * dx +
              (this.tmpWorldHit.y - oy) * dy +
              (this.tmpWorldHit.z - oz) * dz;
            if (along >= minDist && along < bestDist) {
              bestDist = along;
              found = true;
              hitX = this.tmpWorldHit.x;
              hitY = this.tmpWorldHit.y;
              hitZ = this.tmpWorldHit.z;
              this.tmpAB.subVectors(this.tmpB, this.tmpA);
              this.tmpAC.subVectors(this.tmpC, this.tmpA);
              this.tmpNorm.crossVectors(this.tmpAB, this.tmpAC).transformDirection(st.mesh.matrixWorld);
              if (this.tmpNorm.dot(dir) > 0) this.tmpNorm.negate();
              normX = this.tmpNorm.x;
              normY = this.tmpNorm.y;
              normZ = this.tmpNorm.z;
              if (anyHitOnly) {
                return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
              }
            }
          }
        }
      }
    }

    if (!found) return false;
    return this.storeHit(bestDist, hitX, hitY, hitZ, normX, normY, normZ);
  }

  private storeHit(dist: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): true {
    this.hitDistance = dist;
    this.hitPoint.set(x, y, z);
    this.hitNormal.set(nx, ny, nz);
    return true;
  }

  /**
   * Casts a ray from `origin` along unit vector `dir` up to `maxDist`, returning the closest
   * solid canyon obstacle hit in `[minDist, maxDist]`, or `null` if unobstructed.
   */
  castRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    refS: number,
    minDist = 0.05,
    anyHitOnly = false
  ): ObstacleHit | null {
    if (!this.castCore(origin, dir, maxDist, refS, minDist, anyHitOnly)) return null;
    return { distance: this.hitDistance, point: this.hitPoint.clone(), normal: this.hitNormal.clone() };
  }

  /** Allocation-free `castRay` for per-frame callers: distance to the closest hit, or `Infinity`. */
  rayDistance(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, refS: number, minDist = 0.05): number {
    return this.castCore(origin, dir, maxDist, refS, minDist, false) ? this.hitDistance : Infinity;
  }

  /**
   * Fast early-out boolean line-of-sight test between `from` and `to`.
   * Ignores obstacles within `marginStart` of `from` and `marginEnd` of `to`.
   */
  hasLineOfSight(
    from: THREE.Vector3,
    to: THREE.Vector3,
    refS: number,
    marginStart = 0.2,
    marginEnd = 0.45
  ): boolean {
    this.tmpLosDir.subVectors(to, from);
    const totalDist = this.tmpLosDir.length();
    const maxDist = totalDist - marginEnd;
    if (maxDist <= marginStart) return true;
    this.tmpLosDir.multiplyScalar(1 / totalDist);
    return !this.castCore(from, this.tmpLosDir, maxDist, refS, marginStart, true);
  }
}
