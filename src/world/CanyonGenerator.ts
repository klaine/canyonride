import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import { CanyonPath } from './CanyonPath';
import type { CanyonTheme } from './CanyonTheme';
import {
  StrataColumn,
  computeStrataCoord,
  computeStrataDipOffset,
  createStrataColumn,
} from './StrataProfile';
import { buildButteProfile } from './ButteProfile';
import {
  CanyonShaderUniforms,
  applyCanyonAerialHaze,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';
import { buildCanyonBridges, CanyonBridgesRig } from './BridgeBuilder';
import {
  CanyonTerrainPayload,
  computeCanyonTerrainPayload,
  createMacroLightingSamplerFromDem,
} from './CanyonTerrainKernel';
import type {
  SolidStructureColliderData,
  TerrainChunkColliderData,
} from './WorldObstacles';
import {
  createEntitySurfaceMaterial,
  createFabricWeavePBR,
  createWoodenCratePBR,
} from '../entities/EntityMaterials';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';
import { computeWallFlatOffsets, smoothWallPourOffs } from './WallFlatten';
import { createCliffProbe } from './CliffProbe';
import { buildSectionLandmarks } from './SectionLandmarks';
import { createWarningBoardTexture } from './TurnSigns';
import { FrameBudget, LoadingProgressCallback } from '../core/LoadingProgress';

interface CanyonChunk {
  sStart: number;
  sEnd: number;
  cx: number;
  cz: number;
  radius: number;
  mesh: THREE.Mesh;
  /** Same vertices, a tenth of the triangles, for when it's a long way off. */
  farMesh: THREE.Mesh;
}

/** Terrain further behind or ahead of the rider than this (m) is drawn with the light version. */
const FULL_DETAIL_BEHIND = 180;
const FULL_DETAIL_AHEAD = IS_MOBILE_LITE ? 620 : 900;
/** The light version keeps every so many rows & columns of the grid. */
const FAR_ROW_STEP = 4;
const FAR_COL_STEP = 3;

/**
 * Triangles over a thinned-out terrain grid. The first & last rows keep every point: the next chunk may be in full
 * detail, and any point only one of the two has would open a sliver of sky between them.
 * On mountain biomes, outer ridge columns stay dense so distant mountain silhouettes never alias into coarse spikes.
 */
function createFarIndex(numRows: number, totalCols: number, outerRidgeCols = 3, farCols?: number[]): THREE.BufferAttribute {
  const isMountain = outerRidgeCols > 3;
  const rowStep = isMountain ? (IS_MOBILE_LITE ? 3 : numRows <= 48 ? 2 : 3) : FAR_ROW_STEP;
  const rows: number[] = [];
  for (let i = 0; i < numRows - 1; i += rowStep) rows.push(i);
  rows.push(numRows - 1);

  const cols: number[] = [];
  if (farCols) {
    cols.push(...farCols);
  } else if (isMountain) {
    const outerStep = IS_MOBILE_LITE ? 2 : 1;
    const flankEndL = Math.min(totalCols - 1, outerRidgeCols + 12);
    const flankStartR = Math.max(0, totalCols - 1 - outerRidgeCols - 12);
    const outerStartR = Math.max(0, totalCols - 1 - outerRidgeCols);
    let c = 0;
    while (c < totalCols - 1) {
      cols.push(c);
      const step =
        c < outerRidgeCols || c >= outerStartR
          ? outerStep
          : c < flankEndL || c >= flankStartR
            ? 2
            : FAR_COL_STEP;
      c = Math.min(totalCols - 1, c + step);
    }
    cols.push(totalCols - 1);
  } else {
    for (let i = 0; i < totalCols - 1; i += FAR_COL_STEP) cols.push(i);
    cols.push(totalCols - 1);
  }

  const index: number[] = [];
  for (let r = 0; r < rows.length - 1; r++) {
    const top = rows[r] * totalCols;
    const bottom = rows[r + 1] * totalCols;
    const stitchTop = r === 0;
    const stitchBottom = r === rows.length - 2;
    for (let c = 0; c < cols.length - 1; c++) {
      const from = cols[c];
      const to = cols[c + 1];
      const span = to - from;
      const topStep = stitchTop ? 1 : span;
      const bottomStep = stitchBottom ? 1 : span;
      for (let k = from; k < to; k += topStep) index.push(top + k, top + Math.min(to, k + topStep), bottom + from);
      for (let k = from; k < to; k += bottomStep) index.push(top + to, bottom + Math.min(to, k + bottomStep), bottom + k);
    }
  }
  return new THREE.BufferAttribute(new Uint32Array(index), 1);
}

export interface RiverEnvSample {
  waterDepth: number;
  shadowDeficit: number;
  skyDeficit: number;
}

export interface TerrainSurfaceSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface CanyonWorldGeometry {
  group: THREE.Group;
  chunks: CanyonChunk[];
  bridges: CanyonBridgesRig;
  rockMaterial: THREE.MeshStandardMaterial;
  mesaMaterial: THREE.MeshStandardMaterial;
  terrainColliders: TerrainChunkColliderData[];
  solidStructures: SolidStructureColliderData[];
  campLanternPositions: THREE.Vector3[];
  sampleTerrainY: (s: number, wx: number, wy: number, wz: number, maxAbove?: number) => number | null;
  sampleTerrainSurface: (
    s: number,
    wx: number,
    wy: number,
    wz: number,
    maxAbove?: number
  ) => TerrainSurfaceSample | null;
  sampleRiverEnvironment: (
    s: number,
    signedDistFromCenter: number,
    wx: number,
    riverY: number,
    wz: number
  ) => RiverEnvSample;
  sampleMacroLighting: (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number };
  updateVisibility: (playerS: number, playerPos?: THREE.Vector3) => void;
  /** Toggles Lap 2/3 dynamic circuit mutation visuals (fresh rockfall boulders, broken-bridge ramp & sign). */
  setLapMutationState: (lap: number) => void;
  /** Advances animated section landmarks (Boiling Basin thermal steam plumes). */
  updateLandmarks: (time: number) => void;
  /** Hides or restores a Powder Quarry destructible barricade mesh. */
  setBarricadeBreached: (id: number, breached: boolean) => void;
  /** Restores all destructible Powder Quarry barricades on restart. */
  resetBarricades: () => void;
  /** Tunnel roofs get in the way of cameras that look from above or from across the gorge. */
  setRoofsVisible: (visible: boolean, includeBores?: boolean) => void;
  dispose: () => void;
}

function hash11(p: number): number {
  const s = Math.sin(p * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function buildCanyonWorld(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  theme?: CanyonTheme,
  strataColumn?: StrataColumn,
  mobileLite = IS_MOBILE_LITE
): CanyonWorldGeometry {
  const effTheme = theme ?? path.theme;
  const strataCol = strataColumn ?? createStrataColumn(effTheme.formations);
  const payload = computeCanyonTerrainPayload(
    path.seed,
    {},
    { path, theme: effTheme, strataCol },
    mobileLite
  );
  return assembleCanyonWorldFromPayload(payload, path, uniforms, effTheme, strataCol);
}

/**
 * Wraps precomputed TypedArray terrain & DEM shadow buffers (from either CanyonTerrainWorker.ts
 * or synchronous boot) into Three.js BufferGeometries, bridges, kickers, outlaw camps & mesas.
 */
function createCanyonWorldAssembler(
  payload: CanyonTerrainPayload,
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  effTheme: CanyonTheme,
  strataCol: StrataColumn
) {
  if (uniforms.uStrataMaxY) {
    uniforms.uStrataMaxY.value = path.strataMaxY;
  }
  const group = new THREE.Group();
  const rockMaterial = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: true,
    keySuffix: 'canyon-trail',
  });
  const mesaMaterial = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: false,
    isFarHorizon: true,
    keySuffix: 'canyon-mesa',
  });
  const disposables: { dispose: () => void }[] = [];
  const featureVis: {
    sStart: number;
    sEnd: number;
    cx: number;
    cz: number;
    radius: number;
    object: THREE.Object3D;
    shadowCasters: THREE.Object3D[];
    inShadow: boolean;
  }[] = [];

  // Upload RGBA16F GPU Macro Shadow-Ceiling & Horizon-Elevation Probe Texture
  if (uniforms.uMacroLightTex && uniforms.uMacroLightBounds) {
    const pd = payload.probeData;
    const prevTex = uniforms.uMacroLightTex.value;
    const nextTex = new THREE.DataTexture(
      pd.halfRgba,
      pd.width,
      pd.height,
      THREE.RGBAFormat,
      THREE.HalfFloatType
    );
    nextTex.minFilter = THREE.LinearFilter;
    nextTex.magFilter = THREE.LinearFilter;
    nextTex.wrapS = THREE.ClampToEdgeWrapping;
    nextTex.wrapT = THREE.ClampToEdgeWrapping;
    nextTex.needsUpdate = true;
    uniforms.uMacroLightTex.value = nextTex;
    uniforms.uMacroLightBounds.value.set(pd.minX, pd.minZ, pd.invSpanX, pd.invSpanZ);
    prevTex.dispose();
  }

  const sampleMacroLighting = createMacroLightingSamplerFromDem(
    payload.demGrid,
    uniforms.uSunDir.value
  );
  const riverProfiles = payload.riverProfiles;
  const chunks: CanyonChunk[] = [];
  const terrainColliders: TerrainChunkColliderData[] = [];
  const colliderRowStripBounds: Float32Array[] = [];
  let bridges!: CanyonBridgesRig;
  const solidStructures: SolidStructureColliderData[] = [];
  let prevStructCount = 0;
  const campLanternPositions: THREE.Vector3[] = [];
  let lapMutationRig!: ReturnType<typeof buildLapMutationProps>;
  let landmarks!: ReturnType<typeof buildSectionLandmarks>;

  const addChunk = (i: number) => {
    const ch = payload.chunks[i];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(ch.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(ch.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(ch.uvs, 2));
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(ch.trailInfos, 4));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(ch.geoMetas, 3));
    geo.setAttribute('aBounce', new THREE.BufferAttribute(ch.bounce, 4, true));
    // Wall data, its pour-off strength spread along the wall so varnish streaks thin out across a pour-off's edge
    geo.setAttribute('aWallMeta', new THREE.BufferAttribute(smoothWallPourOffs(payload.chunks, i), 4, true));
    // Offset from the wall smoothed down the canyon: far strata contacts follow the smoothed wall (WallFlatten.ts)
    geo.setAttribute('aWallFlat', new THREE.BufferAttribute(computeWallFlatOffsets(payload.chunks, i), 1));
    geo.setIndex(new THREE.BufferAttribute(ch.indices, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
    const farGeo = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geo.attributes)) farGeo.setAttribute(name, attribute);
    farGeo.setIndex(createFarIndex(ch.numRows, ch.totalCols, ch.outerRidgeCols, ch.farCols));
    farGeo.boundingBox = geo.boundingBox;
    farGeo.boundingSphere = geo.boundingSphere;
    const farMesh = new THREE.Mesh(farGeo, rockMaterial);
    farMesh.receiveShadow = true;
    farMesh.castShadow = true;
    farMesh.visible = false;
    group.add(farMesh);
    const cx = (ch.minX + ch.maxX) * 0.5;
    const cz = (ch.minZ + ch.maxZ) * 0.5;
    const cRad = Math.hypot(ch.maxX - ch.minX, ch.maxZ - ch.minZ) * 0.5 + 16;
    chunks.push({ sStart: ch.sStart, sEnd: ch.sEnd, cx, cz, radius: cRad, mesh, farMesh });
    if (ch.sStart <= path.canyonLength + 40) {
      terrainColliders.push({
        sStart: ch.sStart,
        sEnd: ch.sEnd,
        numRows: ch.numRows,
        totalCols: ch.totalCols,
        minX: ch.minX,
        maxX: ch.maxX,
        minZ: ch.minZ,
        maxZ: ch.maxZ,
        positions: ch.positions,
      });
      // Precompute 2D XZ bounding box per adjacent row strip [r, r+1] for O(1) exact triangle queries
      const stripCount = Math.max(0, ch.numRows - 1);
      const stripBounds = new Float32Array(stripCount * 4);
      const pos = ch.positions;
      const tcCols = ch.totalCols;
      for (let r = 0; r < stripCount; r++) {
        let sMinX = Infinity;
        let sMaxX = -Infinity;
        let sMinZ = Infinity;
        let sMaxZ = -Infinity;
        const startVert = r * tcCols;
        const endVert = (r + 2) * tcCols;
        for (let v = startVert; v < endVert; v++) {
          const vx = pos[v * 3];
          const vz = pos[v * 3 + 2];
          if (vx < sMinX) sMinX = vx;
          if (vx > sMaxX) sMaxX = vx;
          if (vz < sMinZ) sMinZ = vz;
          if (vz > sMaxZ) sMaxZ = vz;
        }
        const bi = r * 4;
        stripBounds[bi] = sMinX;
        stripBounds[bi + 1] = sMaxX;
        stripBounds[bi + 2] = sMinZ;
        stripBounds[bi + 3] = sMaxZ;
      }
      colliderRowStripBounds.push(stripBounds);
    }
  };

  const buildBridgesStep = () => {
    bridges = buildCanyonBridges(path, rockMaterial, uniforms);
    group.add(bridges.group);
    solidStructures.push(...bridges.solidObjects);
    prevStructCount = solidStructures.length;
  };

  const buildTrailStructuresStep = () => {
    buildKickerMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables, sampleMacroLighting);
    buildDropLipMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables, sampleMacroLighting);
    buildStartAndFinishLandmarks(
      path,
      uniforms,
      effTheme,
      group,
      solidStructures,
      campLanternPositions,
      disposables
    );
    if (path.jumpCrossings.length > 0) {
      buildJumpCrossingLandmarks(
        path,
        rockMaterial,
        uniforms,
        group,
        solidStructures,
        campLanternPositions,
        disposables
      );
    }
    if (path.monoliths.length > 0) {
      buildCircuitMonoliths(path, rockMaterial, group, solidStructures, strataCol, disposables);
    }
    lapMutationRig = buildLapMutationProps(path, rockMaterial, uniforms, group, disposables);
  };

  const buildLandmarksStep = () => {
    landmarks = buildSectionLandmarks(path, rockMaterial, uniforms, createCliffProbe(path, terrainColliders));
    disposables.push(landmarks);
    campLanternPositions.push(...landmarks.lanternPositions);
    for (const st of landmarks.structures) group.add(st.object);
    solidStructures.push(...landmarks.structures);
    const tmpBox = new THREE.Box3();
    const tmpCenter = new THREE.Vector3();
    const tmpSize = new THREE.Vector3();
    for (let i = prevStructCount; i < solidStructures.length; i++) {
      const st = solidStructures[i];
      const shadowCasters: THREE.Object3D[] = [];
      st.object.traverse((ch) => {
        if (ch.castShadow) shadowCasters.push(ch);
      });
      tmpBox.setFromObject(st.object);
      tmpBox.getCenter(tmpCenter);
      tmpBox.getSize(tmpSize);
      featureVis.push({
        sStart: st.sStart,
        sEnd: st.sEnd,
        cx: tmpCenter.x,
        cz: tmpCenter.z,
        radius: Math.hypot(tmpSize.x, tmpSize.z) * 0.5 + 14,
        object: st.object,
        shadowCasters,
        inShadow: true,
      });
    }
  };

  const buildMesasStep = () => {
    buildHorizonMesas(path, mesaMaterial, uniforms, group, effTheme, strataCol, disposables);
  };

  const disposePartial = () => {
    for (const c of chunks) {
      c.mesh.geometry.dispose();
      c.farMesh.geometry.dispose();
    }
    for (const d of disposables) d.dispose();
    if (bridges) bridges.dispose();
    rockMaterial.dispose();
    mesaMaterial.dispose();
  };

  const finalize = (): CanyonWorldGeometry => {
  // The worker bakes aWallMeta for terrain chunks only; every other mesh drawn with the terrain material (ramps,
  // decks, arches, tunnels, the Moria hall, monoliths...) gets the neutral value, never WebGL's (0, 0, 0, 1) default.
  // Likewise aWallFlat (made here for terrain chunks): 0 elsewhere.
  fillNeutralWallMeta(group, rockMaterial);

  const sampleBedYFromProfile = (pts: { d: number; y: number }[], signedD: number): number => {
    if (signedD <= pts[0].d) return pts[0].y;
    const last = pts.length - 1;
    if (signedD >= pts[last].d) return pts[last].y;
    for (let i = 0; i < last; i++) {
      if (signedD <= pts[i + 1].d) {
        const span = Math.max(1e-4, pts[i + 1].d - pts[i].d);
        const t = (signedD - pts[i].d) / span;
        return pts[i].y + (pts[i + 1].y - pts[i].y) * t;
      }
    }
    return pts[last].y;
  };

  // Exact barycentric XZ triangle intersection over rendered terrain quads (0.000m vertical error + true slope normal!)
  // The query and best hit so far live out here so the physics step's probes build no closures per call
  let wx = 0;
  let wz = 0;
  let minY = 0;
  let maxY = 0;
  let found = false;
  let bestY = 0;
  let bestNx = 0;
  let bestNy = 0;
  let bestNz = 0;

  const testTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => {
    const v0x = cx - ax;
    const v0z = cz - az;
    const v1x = bx - ax;
    const v1z = bz - az;
    const denom = v0x * v1z - v0z * v1x;
    if (Math.abs(denom) < 1e-7) return;
    const v2x = wx - ax;
    const v2z = wz - az;
    const invDenom = 1 / denom;
    const u = (v2x * v1z - v2z * v1x) * invDenom;
    if (u < -1e-4) return;
    const v = (v0x * v2z - v0z * v2x) * invDenom;
    if (v < -1e-4 || u + v > 1 + 1e-4) return;
    const uc = u < 0 ? 0 : u > 1 ? 1 : u;
    const vc = v < 0 ? 0 : v > 1 - uc ? 1 - uc : v;
    const wc = 1 - uc - vc;
    const y = wc * ay + vc * by + uc * cy;
    if (y > maxY || y < minY) return;
    if (found && y <= bestY) return;

    const e1y = by - ay;
    const e2y = cy - ay;
    let nx = e1y * v0z - v1z * e2y;
    let ny = v1z * v0x - v1x * v0z;
    let nz = v1x * e2y - e1y * v0x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return;
    const sign = ny < 0 ? -1 / len : 1 / len;
    nx *= sign;
    ny *= sign;
    nz *= sign;
    found = true;
    bestY = y;
    bestNx = nx;
    bestNy = ny;
    bestNz = nz;
  };

  const scanChunk = (chunkIdx: number) => {
    const tc = terrainColliders[chunkIdx];
    if (
      tc.minX !== undefined &&
      tc.maxX !== undefined &&
      tc.minZ !== undefined &&
      tc.maxZ !== undefined &&
      (wx < tc.minX - 0.5 || wx > tc.maxX + 0.5 || wz < tc.minZ - 0.5 || wz > tc.maxZ + 0.5)
    ) {
      return;
    }
    const { positions, numRows, totalCols } = tc;
    const stripBounds = colliderRowStripBounds[chunkIdx];
    const stripCount = numRows - 1;
    for (let r = 0; r < stripCount; r++) {
      const bi = r * 4;
      if (
        wx < stripBounds[bi] - 0.05 ||
        wx > stripBounds[bi + 1] + 0.05 ||
        wz < stripBounds[bi + 2] - 0.05 ||
        wz > stripBounds[bi + 3] + 0.05
      ) {
        continue;
      }
      const row0 = r * totalCols;
      const row1 = (r + 1) * totalCols;
      for (let c = 0; c < totalCols - 1; c++) {
        const ia = (row0 + c) * 3;
        const ib = (row0 + c + 1) * 3;
        const id = (row1 + c) * 3;
        const ie = (row1 + c + 1) * 3;
        const ax = positions[ia];
        const bx = positions[ib];
        const dx = positions[id];
        const ex = positions[ie];
        const qMinX = Math.min(ax, bx, dx, ex);
        if (wx < qMinX - 0.05) continue;
        const qMaxX = Math.max(ax, bx, dx, ex);
        if (wx > qMaxX + 0.05) continue;
        const az = positions[ia + 2];
        const bz = positions[ib + 2];
        const dz = positions[id + 2];
        const ez = positions[ie + 2];
        const qMinZ = Math.min(az, bz, dz, ez);
        if (wz < qMinZ - 0.05) continue;
        const qMaxZ = Math.max(az, bz, dz, ez);
        if (wz > qMaxZ + 0.05) continue;

        const ay = positions[ia + 1];
        const by = positions[ib + 1];
        const dy = positions[id + 1];
        const ey = positions[ie + 1];
        if (Math.max(ay, by, dy, ey) < minY || Math.min(ay, by, dy, ey) > maxY) continue;

        // Exact same triangulation as CanyonTerrainKernel: (a, b, d) and (b, e, d)
        testTri(ax, ay, az, bx, by, bz, dx, dy, dz);
        testTri(bx, by, bz, ex, ey, ez, dx, dy, dz);
      }
    }
  };

  const sampleTerrainSurface = (
    s: number,
    qx: number,
    wy: number,
    qz: number,
    maxAbove = 3.5
  ): TerrainSurfaceSample | null => {
    wx = qx;
    wz = qz;
    minY = wy - 16.0;
    maxY = wy + maxAbove;
    found = false;
    for (let i = 0; i < terrainColliders.length; i++) {
      const tc = terrainColliders[i];
      if (!path.isCircuit && (s < tc.sStart - 16 || s > tc.sEnd + 16)) continue;
      scanChunk(i);
    }
    return found ? { y: bestY, nx: bestNx, ny: bestNy, nz: bestNz } : null;
  };

  return {
    group,
    chunks,
    bridges,
    rockMaterial,
    mesaMaterial,
    terrainColliders,
    solidStructures,
    campLanternPositions,
    sampleRiverEnvironment(
      s: number,
      signedDistFromCenter: number,
      wx: number,
      riverY: number,
      wz: number
    ): RiverEnvSample {
      let bedY = riverY - 2.6;
      if (riverProfiles.length > 0) {
        if (s <= riverProfiles[0].s) {
          bedY = sampleBedYFromProfile(riverProfiles[0].pts, signedDistFromCenter);
        } else if (s >= riverProfiles[riverProfiles.length - 1].s) {
          const lastProf = riverProfiles[riverProfiles.length - 1];
          const lastRiverY = path.sampleExtendedDualWall(lastProf.s).riverY;
          const relY = sampleBedYFromProfile(lastProf.pts, signedDistFromCenter) - lastRiverY;
          bedY = riverY + relY;
        } else {
          let lo = 0;
          let hi = riverProfiles.length - 1;
          while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (riverProfiles[mid].s <= s) lo = mid;
            else hi = mid;
          }
          const p0 = riverProfiles[lo];
          const p1 = riverProfiles[hi];
          const t = (s - p0.s) / Math.max(1e-4, p1.s - p0.s);
          const y0 = sampleBedYFromProfile(p0.pts, signedDistFromCenter);
          const y1 = sampleBedYFromProfile(p1.pts, signedDistFromCenter);
          bedY = y0 + (y1 - y0) * t;
        }
      }
      const lit = sampleMacroLighting(wx, riverY + 0.25, wz);
      return {
        waterDepth: riverY - bedY,
        shadowDeficit: lit.shadowDeficit,
        skyDeficit: lit.skyDeficit,
      };
    },
    sampleMacroLighting,
    sampleTerrainSurface,
    // Exact mesh height query (uses barycentric triangle hit first, with tight nearest-segment fallback for edge props)
    sampleTerrainY(s: number, wx: number, wy: number, wz: number, maxAbove = 3.5): number | null {
      const exact = sampleTerrainSurface(s, wx, wy, wz, maxAbove);
      if (exact !== null) return exact.y;

      const sampleChunk = (chunk: TerrainChunkColliderData, useS: number | null): { y: number; distSq: number } | null => {
        const { positions, numRows, totalCols } = chunk;
        const sampleRow = (row: number): { y: number; distSq: number } | null => {
          const base = row * totalCols;
          let bestY: number | null = null;
          let bestDistSq = 2.25;
          for (let c = 0; c < totalCols - 1; c++) {
            const i0 = (base + c) * 3;
            const i1 = (base + c + 1) * 3;
            const ax = positions[i0];
            const az = positions[i0 + 2];
            const bx = positions[i1];
            const bz = positions[i1 + 2];
            const dx = bx - ax;
            const dz = bz - az;
            const lenSq = dx * dx + dz * dz;
            const u = lenSq > 1e-6 ? THREE.MathUtils.clamp(((wx - ax) * dx + (wz - az) * dz) / lenSq, 0, 1) : 0;
            const px = ax + dx * u;
            const pz = az + dz * u;
            const distSq = (wx - px) * (wx - px) + (wz - pz) * (wz - pz);
            if (distSq < bestDistSq) {
              const y = positions[i0 + 1] + (positions[i1 + 1] - positions[i0 + 1]) * u;
              if (y <= wy + maxAbove && y >= wy - 12.5) {
                bestDistSq = distSq;
                bestY = y;
              }
            }
          }
          return bestY !== null ? { y: bestY, distSq: bestDistSq } : null;
        };

        if (useS !== null) {
          const rowF = THREE.MathUtils.clamp(
            ((useS - chunk.sStart) / Math.max(1e-4, chunk.sEnd - chunk.sStart)) * (numRows - 1),
            0,
            numRows - 1
          );
          const r0 = Math.floor(rowF);
          const r1 = Math.min(numRows - 1, r0 + 1);
          const rt = rowF - r0;
          const h0 = sampleRow(r0);
          if (r0 === r1) return h0;
          const h1 = sampleRow(r1);
          if (h0 && h1) return { y: h0.y + (h1.y - h0.y) * rt, distSq: Math.min(h0.distSq, h1.distSq) };
          return h0 ?? h1;
        }
        let bestRow = 0;
        let bestRowD2 = Infinity;
        const probeCols = [Math.min(totalCols - 1, 18), totalCols >> 1, Math.max(0, totalCols - 19)];
        for (let r = 0; r < numRows; r += 2) {
          for (let pi = 0; pi < 3; pi++) {
            const idx = (r * totalCols + probeCols[pi]) * 3;
            const d2 = (wx - positions[idx]) ** 2 + (wz - positions[idx + 2]) ** 2;
            if (d2 < bestRowD2) {
              bestRowD2 = d2;
              bestRow = r;
            }
          }
        }
        let best: { y: number; distSq: number } | null = null;
        for (let r = Math.max(0, bestRow - 8); r <= Math.min(numRows - 1, bestRow + 8); r++) {
          const h = sampleRow(r);
          if (h && (!best || h.distSq < best.distSq)) best = h;
        }
        return best;
      };

      if (!path.isCircuit) {
        let chunk: TerrainChunkColliderData | null = null;
        for (let i = 0; i < terrainColliders.length; i++) {
          const tc = terrainColliders[i];
          if (s >= tc.sStart - 1 && s <= tc.sEnd + 1) {
            chunk = tc;
            break;
          }
        }
        if (!chunk) return null;
        return sampleChunk(chunk, s)?.y ?? null;
      }

      let bestHit: { y: number; distSq: number } | null = null;
      for (let i = 0; i < terrainColliders.length; i++) {
        const tc = terrainColliders[i];
        if (
          tc.minX !== undefined &&
          tc.maxX !== undefined &&
          tc.minZ !== undefined &&
          tc.maxZ !== undefined &&
          (wx < tc.minX - 12 || wx > tc.maxX + 12 || wz < tc.minZ - 12 || wz > tc.maxZ + 12)
        ) {
          continue;
        }
        const hit = sampleChunk(tc, null);
        if (hit && (!bestHit || hit.distSq < bestHit.distSq)) bestHit = hit;
      }
      return bestHit?.y ?? null;
    },
    updateVisibility(playerS: number, playerPos?: THREE.Vector3) {
      const spatial = path.isCircuit && playerPos !== undefined;
      for (const chunk of chunks) {
        let near: boolean;
        let wantShadow: boolean;
        if (spatial) {
          const dist = Math.hypot(chunk.cx - playerPos.x, chunk.cz - playerPos.z) - chunk.radius;
          near = dist < (IS_MOBILE_LITE ? 540 : 820);
          wantShadow = near && dist < 95;
        } else {
          near = chunk.sEnd >= playerS - FULL_DETAIL_BEHIND && chunk.sStart <= playerS + FULL_DETAIL_AHEAD;
          wantShadow = near && chunk.sEnd >= playerS - 75 && chunk.sStart <= playerS + 75;
        }
        chunk.mesh.visible = near;
        chunk.farMesh.visible = !near;
        chunk.mesh.castShadow = wantShadow;
      }
      bridges.updateVisibility(playerS, playerPos);
      for (let i = 0; i < featureVis.length; i++) {
        const fv = featureVis[i];
        let vis: boolean;
        let wantShadow: boolean;
        if (spatial) {
          const dist = Math.hypot(fv.cx - playerPos.x, fv.cz - playerPos.z) - fv.radius;
          vis = dist < 860;
          wantShadow = vis && dist < 100;
        } else {
          vis = fv.sEnd >= playerS - 180 && fv.sStart <= playerS + 860;
          wantShadow = vis && fv.sEnd >= playerS - 75 && fv.sStart <= playerS + 85;
        }
        fv.object.visible = vis;
        if (wantShadow !== fv.inShadow) {
          fv.inShadow = wantShadow;
          for (let j = 0; j < fv.shadowCasters.length; j++) {
            fv.shadowCasters[j].castShadow = wantShadow;
          }
        }
      }
    },
    setLapMutationState(lap: number) {
      lapMutationRig.setLap(lap);
    },
    updateLandmarks(time: number) {
      landmarks.update(time);
    },
    setBarricadeBreached(id: number, breached: boolean) {
      landmarks.setBarricadeBreached(id, breached);
    },
    resetBarricades() {
      landmarks.resetBarricades();
    },
    setRoofsVisible(visible: boolean, includeBores = false) {
      for (const roof of landmarks.roofs) roof.visible = visible;
      for (const bore of landmarks.boreRoofs) bore.visible = includeBores ? visible : true;
    },
    dispose() {
      disposePartial();
    },
  };
  };

  return {
    chunkCount: payload.chunks.length,
    addChunk,
    buildBridgesStep,
    buildTrailStructuresStep,
    buildLandmarksStep,
    buildMesasStep,
    disposePartial,
    finalize,
  };
}

export function assembleCanyonWorldFromPayload(
  payload: CanyonTerrainPayload,
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  effTheme: CanyonTheme,
  strataCol: StrataColumn
): CanyonWorldGeometry {
  const assembler = createCanyonWorldAssembler(payload, path, uniforms, effTheme, strataCol);
  for (let i = 0; i < assembler.chunkCount; i++) assembler.addChunk(i);
  assembler.buildBridgesStep();
  assembler.buildTrailStructuresStep();
  assembler.buildLandmarksStep();
  assembler.buildMesasStep();
  return assembler.finalize();
}

/**
 * Time-sliced async version of assembleCanyonWorldFromPayload that yields between terrain
 * chunk wrapping, bridges, trail structures, section landmarks, and horizon mesas.
 */
export async function assembleCanyonWorldFromPayloadAsync(
  payload: CanyonTerrainPayload,
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  effTheme: CanyonTheme,
  strataCol: StrataColumn,
  onProgress?: LoadingProgressCallback,
  isCancelled?: () => boolean
): Promise<CanyonWorldGeometry | null> {
  const budget = new FrameBudget(12);
  const assembler = createCanyonWorldAssembler(payload, path, uniforms, effTheme, strataCol);

  onProgress?.(0.05, 'BUILDING TERRAIN MESHES');
  for (let i = 0; i < assembler.chunkCount; i++) {
    if (isCancelled?.()) {
      assembler.disposePartial();
      return null;
    }
    assembler.addChunk(i);
    if (budget.shouldYield()) {
      onProgress?.(
        0.05 + ((i + 1) / Math.max(1, assembler.chunkCount)) * 0.30,
        'BUILDING TERRAIN MESHES',
        `CHUNK ${i + 1} / ${assembler.chunkCount}`
      );
      await budget.yieldNow();
    }
  }
  if (isCancelled?.()) {
    assembler.disposePartial();
    return null;
  }

  onProgress?.(0.38, 'CONSTRUCTING BRIDGES');
  await budget.yieldNow();
  if (isCancelled?.()) {
    assembler.disposePartial();
    return null;
  }
  assembler.buildBridgesStep();

  onProgress?.(0.56, 'BUILDING RAMPS & STRUCTURES');
  await budget.yieldNow();
  if (isCancelled?.()) {
    assembler.disposePartial();
    return null;
  }
  assembler.buildTrailStructuresStep();

  onProgress?.(0.72, 'BUILDING CANYON LANDMARKS');
  await budget.yieldNow();
  if (isCancelled?.()) {
    assembler.disposePartial();
    return null;
  }
  assembler.buildLandmarksStep();

  onProgress?.(0.88, 'SCULPTING HORIZON MESAS');
  await budget.yieldNow();
  if (isCancelled?.()) {
    assembler.disposePartial();
    return null;
  }
  assembler.buildMesasStep();

  onProgress?.(1.0, 'CANYON GEOMETRY READY');
  return assembler.finalize();
}

/** Neutral `aWallMeta` (no drip source, unused G = 128, no seep, sheltered from the rim) on every mesh under `root`
 * drawn with `material` that has none yet. */
function fillNeutralWallMeta(root: THREE.Object3D, material: THREE.Material): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.material !== material) return;
    const geo = mesh.geometry;
    const n = geo.getAttribute('position').count;
    if (!geo.getAttribute('aWallFlat')) geo.setAttribute('aWallFlat', new THREE.BufferAttribute(new Float32Array(n), 1));
    if (geo.getAttribute('aWallMeta')) return;
    const data = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      data[i * 4 + 1] = 128;
      data[i * 4 + 3] = 255;
    }
    geo.setAttribute('aWallMeta', new THREE.BufferAttribute(data, 4, true));
  });
}

function buildKickerMeshes(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  disposables: { dispose: () => void }[],
  sampleMacroLighting: (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number }
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    roughness: 0.9,
    metalness: 0.03,
    color: 0xb89c80,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'kicker-timber');
  disposables.push(timberMat);

  for (const k of path.kickers) {
    const segs = 12;
    const positions: number[] = [];
    const trailInfos: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const s = k.sStart + u * k.length;
      const ps = path.samplePath(s, k.branch);
      const rampY = ps.ledgeY + k.height * Math.pow(u, 1.68);
      // Deep skirt so the ramp base never hovers over coarse (3.1m mobile) terrain rows or slope changes
      const baseY = ps.ledgeY - 1.25;

      const leftD = k.dCenter - k.halfWidth;
      const rightD = k.dCenter + k.halfWidth;
      const pL = new THREE.Vector3(
        ps.trailPos.x + ps.right2D.x * leftD,
        rampY,
        ps.trailPos.z + ps.right2D.z * leftD
      );
      const pR = new THREE.Vector3(
        ps.trailPos.x + ps.right2D.x * rightD,
        rampY,
        ps.trailPos.z + ps.right2D.z * rightD
      );
      const bL = new THREE.Vector3(pL.x, baseY, pL.z);
      const bR = new THREE.Vector3(pR.x, baseY, pR.z);

      positions.push(pL.x, pL.y, pL.z, pR.x, pR.y, pR.z, bL.x, bL.y, bL.z, bR.x, bR.y, bR.z);
      trailInfos.push(-0.4, 0.72, 0.4, 0.72, -1.0, 0.0, 1.0, 0.0);
    }

    for (let i = 0; i < segs; i++) {
      const i0 = i * 4;
      const i1 = (i + 1) * 4;
      indices.push(i0, i0 + 1, i1, i0 + 1, i1 + 1, i1);
      indices.push(i0 + 2, i0, i1 + 2, i0, i1, i1 + 2);
      indices.push(i0 + 1, i0 + 3, i1 + 1, i0 + 3, i1 + 3, i1 + 1);
    }
    const last = segs * 4;
    // Duplicate front takeoff cap vertices so 90-deg lip edge gets crisp outward normals (+tangent2D winding!)
    const capBase = positions.length / 3;
    for (let k = 0; k < 4; k++) {
      const vi = (last + k) * 3;
      const ti = (last + k) * 2;
      positions.push(positions[vi], positions[vi + 1], positions[vi + 2]);
      trailInfos.push(trailInfos[ti], 0.0);
    }
    indices.push(capBase, capBase + 1, capBase + 2, capBase + 1, capBase + 3, capBase + 2);

    const vCount = positions.length / 3;
    const geoMetas = new Float32Array(vCount * 3);
    for (let vi = 0; vi < vCount; vi++) {
      const lit = sampleMacroLighting(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
      geoMetas[vi * 3 + 1] = lit.shadowDeficit;
      geoMetas[vi * 3 + 2] = lit.skyDeficit;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aTrailInfo', new THREE.Float32BufferAttribute(trailInfos, 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(geoMetas, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    disposables.push(geo);

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    solidStructures.push({ sStart: k.sStart - 4, sEnd: k.sEnd + 4, object: mesh });

    const psEnd = path.samplePath(k.sEnd, k.branch);
    const lipY = psEnd.ledgeY + k.height;
    // Timber lip pitched to the exact ramp takeoff angle and seated into the ramp crest: top 1.5cm proud,
    // front face 3cm proud of the ramp's vertical front wall -> no wedge gap or detached overhang.
    const crestSlope = (k.height * 1.68) / k.length + psEnd.slopeTan;
    const rampPitch = Math.atan(crestSlope);
    const beamH = 0.24;
    const beamD = 0.36;
    const lipGeo = new THREE.BoxGeometry(k.halfWidth * 2.02, beamH, beamD);
    disposables.push(lipGeo);
    const lipBeam = new THREE.Mesh(lipGeo, timberMat);
    const kFwd = psEnd.tangent2D;
    const along = beamD * 0.5 - 0.03; // centre sits this far back along the ramp surface
    const cosP = Math.cos(rampPitch);
    const sinP = Math.sin(rampPitch);
    // Surface-aligned offsets: back along ramp (-f) and down along ramp normal (-n)
    const down = beamH * 0.5 - 0.015;
    lipBeam.position.set(
      psEnd.trailPos.x + psEnd.right2D.x * k.dCenter - kFwd.x * (along * cosP - down * sinP),
      lipY - along * sinP - down * cosP,
      psEnd.trailPos.z + psEnd.right2D.z * k.dCenter - kFwd.z * (along * cosP - down * sinP)
    );
    lipBeam.rotation.set(rampPitch, Math.atan2(-kFwd.x, -kFwd.z), 0, 'YXZ');
    lipBeam.castShadow = true;
    lipBeam.receiveShadow = true;
    group.add(lipBeam);
    solidStructures.push({ sStart: k.sEnd - 3, sEnd: k.sEnd + 3, object: lipBeam });
  }
}

function buildDropLipMeshes(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  disposables: { dispose: () => void }[],
  sampleMacroLighting: (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number }
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0xb89c80,
    roughness: 0.9,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'drop-plank');
  disposables.push(timberMat);

  // Coarsest terrain row spacing (mobile 3.1m) + margin: the slab body must reach below wherever the terrain mesh
  // could interpolate between an upper and an already-dropped row, so no daylight ever shows beneath it.
  const TERRAIN_ROW_REACH = 3.4;
  // Inner-wall cheek profile (distance beyond the trail's wall-side edge, height above the shelf). Tracks the
  // hero cliff toe so the slab is keyed into the wall rock instead of stopping short of it.
  const CHEEK_PROFILE: [number, number][] = [
    [0.0, 0.3],
    [0.55, 0.95],
    [1.2, 1.6],
    [1.75, 3.4],
    [2.4, 5.7],
    [3.3, 8.4],
    [4.1, 10.3],
  ];

  for (const dr of path.drops) {
    const sLead = dr.sLipStart - 4.4;
    const sLip = dr.sLipStart;
    const sEnd = dr.sLipEnd;
    const lipLen = Math.max(0.1, sEnd - sLip);
    const deepRefS = sLip + 7.0;

    const stations: number[] = [];
    for (let s = sLead; s < sEnd - 0.05; s += 0.35) stations.push(s);
    stations.push(sEnd);

    // Matches CanyonPath.getSurfaceInfo drop-lip physics 1:1 (plus 2cm so wheels never visually sink)
    const topAt = (s: number, ledgeY: number): number => {
      if (s <= sLip) {
        // Feathered: buried 14cm under the trail at the rear, flush at the lip
        const t = THREE.MathUtils.smoothstep(s, sLead, sLip - 0.6);
        return ledgeY - 0.14 + t * 0.16;
      }
      const lipU = (s - sLip) / lipLen;
      return dr.yUpper - lipU * 0.35 + 0.02;
    };

    interface Ring {
      ps: ReturnType<CanyonPath['samplePath']>;
      pts: { d: number; y: number; ti: [number, number] }[];
      nTop: number;
    }
    const rings: Ring[] = [];
    let wallSign: -1 | 1 = -1;
    let dTrailMin = -4;
    let dTrailMax = 4;

    for (const s of stations) {
      const ps = path.samplePath(s, dr.branch);
      const dw = path.sampleDualWall(s);
      const hw = ps.halfWidth;
      wallSign = ps.rightBound === 'wall' && ps.leftBound !== 'wall' ? 1 : -1;
      const extraOuter = ps.wallSide === -1 ? dw.leftExtraOuterWidth : ps.wallSide === 1 ? dw.rightExtraInnerWidth : 0;
      const extraCliff = ps.wallSide === -1 ? (dw.leftExtraCliffWidth ?? 0) : ps.wallSide === 1 ? (dw.rightExtraCliffWidth ?? 0) : 0;
      // Terrain trail columns span (hw + cliffFlare + 1.15) into the wall and (hw + flare + 0.18) out to the gorge lip
      const wallEdge = hw + extraCliff + 1.15;
      const gorgeEdge = hw + extraOuter + 0.26;
      const top = topAt(s, ps.ledgeY);
      const bottom =
        path.samplePath(Math.min(s + TERRAIN_ROW_REACH, deepRefS), dr.branch).ledgeY - 0.95;

      // Build in "wall-relative" coordinate w (w>0 towards wall), then convert to signed d = wallSign * w
      const prof: { w: number; y: number; ti: [number, number] }[] = [];
      const latFor = (w: number): number => {
        const d = wallSign * w;
        const dMin = wallSign < 0 ? -wallEdge : -gorgeEdge;
        const dMax = wallSign < 0 ? gorgeEdge : wallEdge;
        return THREE.MathUtils.clamp(((d - dMin) / Math.max(0.5, dMax - dMin)) * 2 - 1, -1, 1);
      };
      // Gorge-side bevel + top surface (gorge edge -> wall toe)
      prof.push({ w: -(gorgeEdge + 0.1), y: top - 0.26, ti: [-1.2, 0.0] });
      const trailWs = [-gorgeEdge, -hw * 0.7, -hw * 0.3, 0, hw * 0.3, hw * 0.72, hw, wallEdge - 0.4];
      for (const w of trailWs) {
        // Keep drop-lip slab top flush with flat lipY in CanyonPath.getSurfaceInfo so tires never sink into a berm
        prof.push({ w, y: top, ti: [latFor(w), 1.0] });
      }
      // Wall cheek rising into the hero cliff toe
      for (const [x, h] of CHEEK_PROFILE) {
        prof.push({ w: wallEdge + x, y: top + h, ti: [-1.1, x < 0.6 ? 0.35 : 0.0] });
      }
      const nTop = prof.length;
      // Deepest point of the wall cheek (inner buried side face drops straight down from here)
      const wInner = wallEdge + CHEEK_PROFILE[CHEEK_PROFILE.length - 1][0];

      // Order points by increasing signed d along the top so triangle winding is outward on both wall sides:
      // top surface (-d -> +d), then down the +d side, along the bottom, and back up the -d side.
      let pts: { d: number; y: number; ti: [number, number] }[];
      if (wallSign < 0) {
        const topPts = prof.slice(0, nTop).map((p) => ({ d: -p.w, y: p.y, ti: p.ti }));
        topPts.reverse(); // now from deep wall (-d) to gorge bevel (+d)
        pts = [
          ...topPts,
          { d: gorgeEdge + 0.32, y: bottom, ti: [-1.2, 0.0] },
          { d: -wInner, y: bottom, ti: [-1.2, 0.0] },
        ];
      } else {
        const topPts = prof.slice(0, nTop).map((p) => ({ d: p.w, y: p.y, ti: p.ti }));
        // already from gorge bevel (-d) to deep wall (+d)
        pts = [
          ...topPts,
          { d: wInner, y: bottom, ti: [-1.2, 0.0] },
          { d: -(gorgeEdge + 0.32), y: bottom, ti: [-1.2, 0.0] },
        ];
      }
      rings.push({ ps, pts, nTop });
      dTrailMin = wallSign < 0 ? -wallEdge : -gorgeEdge;
      dTrailMax = wallSign < 0 ? gorgeEdge : wallEdge;
    }

    // Sweep the closed profile along the path. Each perimeter edge becomes its own strip so creases stay crisp,
    // except the continuous top surface which shares vertices for smooth shading.
    const positions: number[] = [];
    const trailInfos: number[] = [];
    const indices: number[] = [];
    const nPts = rings[0].pts.length;
    const worldOf = (ring: Ring, k: number, out: THREE.Vector3): THREE.Vector3 => {
      const p = ring.pts[k];
      return out.set(
        ring.ps.trailPos.x + ring.ps.right2D.x * p.d,
        p.y,
        ring.ps.trailPos.z + ring.ps.right2D.z * p.d
      );
    };
    const tmpV = new THREE.Vector3();
    const addStrip = (kList: number[]): void => {
      const base = positions.length / 3;
      const cols = kList.length;
      for (const ring of rings) {
        for (const k of kList) {
          worldOf(ring, k, tmpV);
          positions.push(tmpV.x, tmpV.y, tmpV.z);
          trailInfos.push(ring.pts[k].ti[0], ring.pts[k].ti[1]);
        }
      }
      for (let i = 0; i < rings.length - 1; i++) {
        for (let j = 0; j < cols - 1; j++) {
          const a = base + i * cols + j;
          const b = a + 1;
          const c = a + cols;
          const e = c + 1;
          // (A_i, B_i, A_i+1) with profile running +d gives an outward (up) normal
          indices.push(a, b, c, b, e, c);
        }
      }
    };
    const nTop = rings[0].nTop;
    const topK: number[] = [];
    for (let k = 0; k < nTop; k++) topK.push(k);
    addStrip(topK); // continuous top: wall cheek -> trail -> gorge bevel (or reverse)
    addStrip([nTop - 1, nTop]); // side face
    addStrip([nTop, nTop + 1]); // bottom
    addStrip([nTop + 1, 0]); // other side face

    // End caps (front cliff face at the lip + buried rear cap), triangulated from the ring's 2D profile
    const addCap = (ring: Ring, facingSign: 1 | -1): void => {
      const capTris = THREE.ShapeUtils.triangulateShape(
        ring.pts.map((p) => new THREE.Vector2(p.d, p.y)),
        []
      );
      const base = positions.length / 3;
      for (let k = 0; k < nPts; k++) {
        worldOf(ring, k, tmpV);
        positions.push(tmpV.x, tmpV.y, tmpV.z);
        trailInfos.push(-1.2, 0.0);
      }
      const fwd = ring.ps.tangent2D;
      const v0 = new THREE.Vector3();
      const v1 = new THREE.Vector3();
      const v2 = new THREE.Vector3();
      for (const tri of capTris) {
        worldOf(ring, tri[0], v0);
        worldOf(ring, tri[1], v1);
        worldOf(ring, tri[2], v2);
        const n = v1.sub(v0).cross(v2.sub(v0));
        const facing = n.x * fwd.x + n.z * fwd.z;
        if (facing * facingSign >= 0) indices.push(base + tri[0], base + tri[1], base + tri[2]);
        else indices.push(base + tri[0], base + tri[2], base + tri[1]);
      }
    };
    const frontRing = rings[rings.length - 1];
    addCap(frontRing, 1);
    addCap(rings[0], -1);

    const vCount = positions.length / 3;
    const geoMetas = new Float32Array(vCount * 3);
    for (let vi = 0; vi < vCount; vi++) {
      const lit = sampleMacroLighting(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
      geoMetas[vi * 3 + 1] = lit.shadowDeficit;
      geoMetas[vi * 3 + 2] = lit.skyDeficit;
    }

    const rockGeo = new THREE.BufferGeometry();
    rockGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    rockGeo.setAttribute('aTrailInfo', new THREE.Float32BufferAttribute(trailInfos, 2));
    rockGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(geoMetas, 3));
    rockGeo.setIndex(indices);
    rockGeo.computeVertexNormals();
    rockGeo.computeBoundingBox();
    rockGeo.computeBoundingSphere();
    disposables.push(rockGeo);

    const deck = new THREE.Mesh(rockGeo, rockMaterial);
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);
    solidStructures.push({ sStart: sLead - 2, sEnd: sEnd + 4, object: deck });

    // Weathered timber lip sill seated INTO the stone edge: top 1.5cm proud of the slab, front face 4cm proud of
    // the cliff face, body embedded in the rock, pitched to the exact lip slope -> zero visible seam.
    const psEnd = frontRing.ps;
    const boardDepth = 0.34;
    const boardH = 0.22;
    const boardW = dTrailMax - dTrailMin - 0.2;
    const boardMidD = (dTrailMin + dTrailMax) * 0.5;
    const lipPitch = -Math.atan(0.35 / lipLen);
    const lipTopY = topAt(sEnd, psEnd.ledgeY);
    const lipTimberGeo = new THREE.BoxGeometry(boardW, boardH, boardDepth);
    disposables.push(lipTimberGeo);
    const lipTimber = new THREE.Mesh(lipTimberGeo, timberMat);
    const fwd = psEnd.tangent2D;
    const back = boardDepth * 0.5 - 0.04;
    lipTimber.position.set(
      psEnd.trailPos.x + psEnd.right2D.x * boardMidD - fwd.x * back,
      lipTopY + 0.015 - boardH * 0.5 + Math.sin(-lipPitch) * back,
      psEnd.trailPos.z + psEnd.right2D.z * boardMidD - fwd.z * back
    );
    lipTimber.rotation.set(lipPitch, Math.atan2(-fwd.x, -fwd.z), 0, 'YXZ');
    lipTimber.castShadow = true;
    lipTimber.receiveShadow = true;
    group.add(lipTimber);
    solidStructures.push({ sStart: sEnd - 3, sEnd: sEnd + 3, object: lipTimber });
  }
}

function buildStartAndFinishLandmarks(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  theme: CanyonTheme,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  campLanternPositions: THREE.Vector3[],
  disposables: { dispose: () => void }[]
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x6f4b30,
    roughness: 0.90,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'arch-timber');
  const bannerMat = new THREE.MeshStandardMaterial({
    color: 0xb84620,
    roughness: 0.78,
  });
  applyCanyonAerialHaze(bannerMat, uniforms, 'arch-banner');
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xd9a03b,
    roughness: 0.56,
  });
  applyCanyonAerialHaze(goldMat, uniforms, 'arch-gold');

  const cratePbr = createWoodenCratePBR();
  const awningPbr = createFabricWeavePBR('#b89b72', 'rgba(138, 92, 54, 0.28)');
  for (const tex of [
    cratePbr.map,
    cratePbr.bumpMap,
    cratePbr.normalMap,
    cratePbr.roughnessMap,
    awningPbr.map,
    awningPbr.bumpMap,
    awningPbr.normalMap,
    awningPbr.roughnessMap,
  ]) {
    if (!tex.userData?.sharedCached) disposables.push(tex);
  }

  const crateMat = new THREE.MeshStandardMaterial({
    map: cratePbr.map,
    normalMap: cratePbr.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: cratePbr.roughnessMap,
    roughness: 0.92,
  });
  applyCanyonAerialHaze(crateMat, uniforms, 'camp-crate');

  const awningMat = createEntitySurfaceMaterial(
    {
      map: awningPbr.map,
      normalMap: awningPbr.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: awningPbr.roughnessMap,
      roughness: 0.94,
      side: THREE.DoubleSide,
    },
    {
      sheen: 0.65,
      sheenRoughness: 0.72,
      sheenColor: new THREE.Color(0xe6cba4),
    }
  );
  applyCanyonAerialHaze(awningMat, uniforms, 'camp-awning');
  // Subtle GPU desert-breeze billow across the pitched camp canvas awning
  const prevAwningCompile = awningMat.onBeforeCompile;
  awningMat.customProgramCacheKey = () => 'camp-awning-billow-v1';
  awningMat.onBeforeCompile = (shader, renderer) => {
    if (prevAwningCompile) prevAwningCompile.call(awningMat, shader, renderer);
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float sagMask = (1.0 - abs(uv.x * 2.0 - 1.0)) * (0.35 + 0.65 * (1.0 - abs(uv.y * 2.0 - 1.0)));
          float billow = sin(uTime * 3.1 + position.x * 2.8 + position.y * 2.2) * 0.065;
          transformed.z += (-0.12 + billow) * sagMask;
        }`
      );
  };

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x26211e,
    roughness: 0.52,
    metalness: 0.82,
  });
  applyCanyonAerialHaze(ironMat, uniforms, 'camp-iron');

  const isWarmLit =
    theme.timeOfDayId === 'dawn' || theme.timeOfDayId === 'sunset' || theme.rainIntensity > 0.15;
  const lanternFlameMat = new THREE.MeshStandardMaterial({
    color: 0xffc66e,
    emissive: 0xff7e1c,
    emissiveIntensity: isWarmLit ? 3.8 : 0.85,
    roughness: 0.2,
  });

  const postGeo = new THREE.CylinderGeometry(0.24, 0.32, 7.6, 8);
  const kneeBraceGeo = new THREE.BoxGeometry(1.65, 0.24, 0.24);
  const crateGeo = new THREE.BoxGeometry(0.84, 0.66, 0.78);
  const caskGeo = new THREE.CylinderGeometry(0.36, 0.32, 0.92, 12);
  const caskHoopGeo = new THREE.TorusGeometry(0.355, 0.022, 6, 14);
  caskHoopGeo.rotateX(Math.PI * 0.5);
  const awningPoleGeo = new THREE.CylinderGeometry(0.06, 0.075, 2.85, 7);
  const awningClothGeo = new THREE.PlaneGeometry(3.1, 2.4, 8, 6);
  const lanternCapGeo = new THREE.ConeGeometry(0.17, 0.11, 8);
  const lanternCageGeo = new THREE.CylinderGeometry(0.11, 0.10, 0.06, 8);
  const lanternGlassGeo = new THREE.CylinderGeometry(0.092, 0.078, 0.22, 10);

  disposables.push(
    timberMat,
    bannerMat,
    goldMat,
    crateMat,
    awningMat,
    ironMat,
    lanternFlameMat,
    postGeo,
    kneeBraceGeo,
    crateGeo,
    caskGeo,
    caskHoopGeo,
    awningPoleGeo,
    awningClothGeo,
    lanternCapGeo,
    lanternCageGeo,
    lanternGlassGeo
  );

  const buildLanternUnit = (): THREE.Group => {
    const lg = new THREE.Group();
    const cap = new THREE.Mesh(lanternCapGeo, ironMat);
    cap.position.y = 0.15;
    const baseFont = new THREE.Mesh(lanternCageGeo, ironMat);
    baseFont.position.y = -0.13;
    const glass = new THREE.Mesh(lanternGlassGeo, lanternFlameMat);
    lg.add(cap, baseFont, glass);
    return lg;
  };

  const placeArch = (s: number, isFinish: boolean) => {
    const ps = path.samplePath(s, 'main');
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    // Keep all camp props strictly outside the full rideable trail width!
    const span = Math.max(isFinish ? 14.0 : 11.4, ps.halfWidth * 2.0 + 0.85);
    const wallSign = ps.wallSide === 1 ? -1 : 1; // -wallSign is the solid cliff-toe camp apron side
    const campSide = -wallSign;

    const archGroup = new THREE.Group();
    archGroup.position.set(ps.trailPos.x, ps.ledgeY, ps.trailPos.z);
    archGroup.rotation.y = yaw;

    const isAlpineGate = theme.biomeId === 'alpine_gorge';
    const isHimalayaGate = theme.biomeId === 'himalaya';

    if (isHimalayaGate) {
      // Iconic Tibetan Himalayan High-Pass Torana Gate: whitewashed stone piers, crimson monastery frieze, gilded finial & 5-color Lungta prayer flags!
      const whiteStoneMat = new THREE.MeshStandardMaterial({ color: 0xe6ecf2, roughness: 0.88 });
      const crimsonMat = new THREE.MeshStandardMaterial({ color: 0x8f1d18, roughness: 0.78 });
      const himGoldMat = new THREE.MeshStandardMaterial({ color: 0xe2b038, roughness: 0.34, metalness: 0.78 });
      applyCanyonAerialHaze(whiteStoneMat, uniforms, 'himalaya-gate-stone');
      applyCanyonAerialHaze(crimsonMat, uniforms, 'himalaya-gate-crimson');
      applyCanyonAerialHaze(himGoldMat, uniforms, 'himalaya-gate-gold');

      const pierGeo = new THREE.BoxGeometry(1.05, 6.8, 1.05);
      const pierCapGeo = new THREE.BoxGeometry(1.38, 0.55, 1.38);
      const lintelGeo = new THREE.BoxGeometry(span + 2.2, 0.62, 0.78);
      const corniceGeo = new THREE.BoxGeometry(span + 2.8, 0.34, 1.12);
      const spireGeo = new THREE.ConeGeometry(0.45, 1.85, 8);
      const flagGeo = new THREE.PlaneGeometry(0.46, 0.62);
      disposables.push(whiteStoneMat, crimsonMat, himGoldMat, pierGeo, pierCapGeo, lintelGeo, corniceGeo, spireGeo, flagGeo);

      for (const side of [-1, 1]) {
        const pier = new THREE.Mesh(pierGeo, whiteStoneMat);
        pier.position.set(side * (span * 0.5), 2.5, 0);
        pier.castShadow = true;
        pier.receiveShadow = true;
        const cap = new THREE.Mesh(pierCapGeo, crimsonMat);
        cap.position.set(side * (span * 0.5), 5.65, 0);
        const lantern = buildLanternUnit();
        const lx = side * (span * 0.5 - 0.95);
        lantern.position.set(lx, 4.65, 0.36);
        archGroup.add(pier, cap, lantern);
        campLanternPositions.push(
          new THREE.Vector3(lx, 4.65, 0.36).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(archGroup.position)
        );
      }

      const lintel = new THREE.Mesh(lintelGeo, crimsonMat);
      lintel.position.set(0, 6.05, 0);
      lintel.castShadow = true;
      const cornice = new THREE.Mesh(corniceGeo, whiteStoneMat);
      cornice.position.set(0, 6.52, 0);
      const spire = new THREE.Mesh(spireGeo, himGoldMat);
      spire.position.set(0, 7.62, 0);
      archGroup.add(lintel, cornice, spire);

      // 5-color Tibetan Lungta prayer flags strung cleanly across the pass gate opening
      const lungtaColors = [0x1c5ec8, 0xf2f4f8, 0xcc2c24, 0x228444, 0xe8b422];
      const flagCount = Math.max(10, Math.floor(span * 1.45));
      for (let f = 0; f < flagCount; f++) {
        const u = (f + 0.5) / flagCount;
        const fx = (u - 0.5) * (span - 1.2);
        const sag = Math.sin(u * Math.PI) * 0.65;
        const fMat = new THREE.MeshStandardMaterial({
          color: lungtaColors[f % lungtaColors.length],
          roughness: 0.85,
          side: THREE.DoubleSide,
        });
        applyCanyonAerialHaze(fMat, uniforms, 'himalaya-gate-flag');
        disposables.push(fMat);
        const flag = new THREE.Mesh(flagGeo, fMat);
        flag.position.set(fx, 5.45 - sag, 0.06);
        flag.rotation.x = 0.14;
        archGroup.add(flag);
      }

      // Roadside stacked Tibetan stone mani cairn beside the mountain pass gate
      const cairnX = campSide * (span * 0.5 + 1.65);
      for (let c = 0; c < 4; c++) {
        const r = 0.72 - c * 0.14;
        const stGeo = new THREE.CylinderGeometry(r * 0.86, r, 0.36, 7);
        disposables.push(stGeo);
        const st = new THREE.Mesh(stGeo, whiteStoneMat);
        st.position.set(cairnX, 0.18 + c * 0.34, 0.4);
        st.rotation.y = c * 0.8;
        st.castShadow = true;
        archGroup.add(st);
      }

      group.add(archGroup);
      solidStructures.push({ sStart: s - 8, sEnd: s + 8, object: archGroup });
      return;
    }

    if (isAlpineGate) {
      // Swiss / Dolomites Alpine Mountain Pass Timber & Stone Chalet Archway with red-slate gable roof & white cross crest
      const alpineStoneMat = new THREE.MeshStandardMaterial({ color: 0x8d9396, roughness: 0.92 });
      const alpineRoofMat = new THREE.MeshStandardMaterial({ color: 0x7c2822, roughness: 0.80 });
      const swissRedMat = new THREE.MeshStandardMaterial({ color: 0xb82222, roughness: 0.74 });
      const swissWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.78 });
      applyCanyonAerialHaze(alpineStoneMat, uniforms, 'alpine-gate-stone');
      applyCanyonAerialHaze(alpineRoofMat, uniforms, 'alpine-gate-roof');
      applyCanyonAerialHaze(swissRedMat, uniforms, 'alpine-gate-red');
      applyCanyonAerialHaze(swissWhiteMat, uniforms, 'alpine-gate-white');

      const stoneBaseGeo = new THREE.BoxGeometry(1.15, 2.6, 1.15);
      const beamGeo = new THREE.BoxGeometry(span + 2.2, 0.48, 0.52);
      const roofSlopeGeo = new THREE.BoxGeometry(span + 2.8, 0.22, 1.65);
      const shieldGeo = new THREE.BoxGeometry(2.2, 1.35, 0.16);
      const crossVGeo = new THREE.BoxGeometry(0.28, 0.88, 0.20);
      const crossHGeo = new THREE.BoxGeometry(0.88, 0.28, 0.20);
      disposables.push(
        alpineStoneMat,
        alpineRoofMat,
        swissRedMat,
        swissWhiteMat,
        stoneBaseGeo,
        beamGeo,
        roofSlopeGeo,
        shieldGeo,
        crossVGeo,
        crossHGeo
      );

      for (const side of [-1, 1]) {
        const base = new THREE.Mesh(stoneBaseGeo, alpineStoneMat);
        base.position.set(side * (span * 0.5), 0.7, 0);
        base.castShadow = true;
        const post = new THREE.Mesh(postGeo, timberMat);
        post.position.set(side * (span * 0.5), 2.5, 0);
        post.castShadow = true;
        const brace = new THREE.Mesh(kneeBraceGeo, timberMat);
        brace.position.set(side * (span * 0.5 - 0.58), 5.15, 0);
        brace.rotation.z = side * 0.72;
        const lantern = buildLanternUnit();
        const lx = side * (span * 0.5 - 0.85);
        lantern.position.set(lx, 4.45, 0.26);
        archGroup.add(base, post, brace, lantern);
        campLanternPositions.push(
          new THREE.Vector3(lx, 4.45, 0.26).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(archGroup.position)
        );
      }

      const crossBeam = new THREE.Mesh(beamGeo, timberMat);
      crossBeam.position.set(0, 5.85, 0);
      crossBeam.castShadow = true;
      const roofF = new THREE.Mesh(roofSlopeGeo, alpineRoofMat);
      roofF.position.set(0, 6.45, 0.65);
      roofF.rotation.x = 0.52;
      roofF.castShadow = true;
      const roofB = new THREE.Mesh(roofSlopeGeo, alpineRoofMat);
      roofB.position.set(0, 6.45, -0.65);
      roofB.rotation.x = -0.52;
      roofB.castShadow = true;

      const shield = new THREE.Mesh(shieldGeo, isFinish ? goldMat : swissRedMat);
      shield.position.set(0, 5.25, 0.14);
      const crossV = new THREE.Mesh(crossVGeo, swissWhiteMat);
      crossV.position.set(0, 5.25, 0.16);
      const crossH = new THREE.Mesh(crossHGeo, swissWhiteMat);
      crossH.position.set(0, 5.25, 0.16);

      archGroup.add(crossBeam, roofF, roofB, shield, crossV, crossH);
      group.add(archGroup);
      solidStructures.push({ sStart: s - 8, sEnd: s + 8, object: archGroup });
      return;
    }

    const postL = new THREE.Mesh(postGeo, timberMat);
    postL.position.set(-span * 0.5, 2.3, 0);
    postL.castShadow = true;
    const postR = new THREE.Mesh(postGeo, timberMat);
    postR.position.set(span * 0.5, 2.3, 0);
    postR.castShadow = true;

    const beamGeo = new THREE.BoxGeometry(span + 1.6, 0.46, 0.46);
    const bannerGeo = new THREE.BoxGeometry(span * 0.82, 1.05, 0.16);
    disposables.push(beamGeo, bannerGeo);

    const crossBeam = new THREE.Mesh(beamGeo, timberMat);
    crossBeam.position.set(0, 5.8, 0);
    crossBeam.castShadow = true;

    // Diagonal timber knee braces + wrought-iron corner tie collars
    for (const side of [-1, 1]) {
      const brace = new THREE.Mesh(kneeBraceGeo, timberMat);
      brace.position.set(side * (span * 0.5 - 0.58), 5.15, 0);
      brace.rotation.z = side * 0.72;
      brace.castShadow = true;
      archGroup.add(brace);

      // Hanging iron-caged oil lantern suspended under each gantry haunch
      const lantern = buildLanternUnit();
      const lx = side * (span * 0.5 - 0.85);
      const ly = 4.35;
      lantern.position.set(lx, ly, 0.24);
      archGroup.add(lantern);

      const worldLantern = new THREE.Vector3(lx, ly, 0.24)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
        .add(archGroup.position);
      campLanternPositions.push(worldLantern);
    }

    const banner = new THREE.Mesh(bannerGeo, isFinish ? goldMat : bannerMat);
    banner.position.set(0, 5.0, 0);

    // Frontier Trailhead / Extraction Camp props tucked safely onto the solid cliff-toe shoulder
    const campX = campSide * (span * 0.5 + 1.45);
    const crate1 = new THREE.Mesh(crateGeo, crateMat);
    crate1.position.set(campX, 0.33, 0.85);
    crate1.rotation.y = 0.22;
    crate1.castShadow = true;
    crate1.receiveShadow = true;

    const crate2 = new THREE.Mesh(crateGeo, crateMat);
    crate2.scale.set(0.86, 0.85, 0.86);
    crate2.position.set(campX + campSide * 0.76, 0.28, 0.45);
    crate2.rotation.y = -0.35;
    crate2.castShadow = true;

    const crateTop = new THREE.Mesh(crateGeo, crateMat);
    crateTop.scale.set(0.76, 0.76, 0.76);
    crateTop.position.set(campX + campSide * 0.16, 0.90, 0.78);
    crateTop.rotation.y = 0.58;
    crateTop.castShadow = true;

    const cask = new THREE.Mesh(caskGeo, timberMat);
    cask.position.set(campX - campSide * 0.55, 0.46, -0.55);
    cask.castShadow = true;
    for (const hy of [-0.28, 0.28]) {
      const hoop = new THREE.Mesh(caskHoopGeo, ironMat);
      hoop.position.y = hy;
      cask.add(hoop);
    }

    // Pitched desert canvas shade awning beside the camp crates
    const canopyX = campX + campSide * 0.42;
    const awning = new THREE.Mesh(awningClothGeo, awningMat);
    awning.rotation.set(-Math.PI * 0.5 + 0.18, 0, campSide * 0.16);
    awning.position.set(canopyX, 2.52, 0.15);
    awning.castShadow = true;
    archGroup.add(awning);

    for (const [px, pz, ph] of [
      [canopyX - 1.35, -0.95, 1.28],
      [canopyX + 1.35, -0.95, 1.28],
      [canopyX - 1.35, 1.25, 1.15],
      [canopyX + 1.35, 1.25, 1.15],
    ]) {
      const pole = new THREE.Mesh(awningPoleGeo, timberMat);
      pole.position.set(px, ph, pz);
      pole.castShadow = true;
      archGroup.add(pole);
    }

    archGroup.add(postL, postR, crossBeam, banner, crate1, crate2, crateTop, cask);
    group.add(archGroup);
    solidStructures.push({ sStart: s - 8, sEnd: s + 8, object: archGroup });
  };

  if (path.isCircuit) {
    // Single iconic Start / Finish Circuit Gantry right at s = 24m
    placeArch(24, true);
  } else {
    placeArch(24, false);
    placeArch(path.totalLength - 42, true);
  }
}

/**
 * Builds visual launch beacons, overhead warning banners, and flared landing catch aprons
 * for multi-level Jump Crossings (gorge_gap, tier_drop, step_up) so riders spot landings from 150m away!
 */
function buildJumpCrossingLandmarks(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  campLanternPositions: THREE.Vector3[],
  disposables: { dispose: () => void }[]
): void {
  if (path.jumpCrossings.length === 0) return;
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x6f4a2e,
    roughness: 0.9,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'jump-timber');
  const flameMat = new THREE.MeshStandardMaterial({
    color: 0xffd27a,
    emissive: 0xff6e1a,
    emissiveIntensity: 3.8,
    roughness: 0.2,
  });
  const jumpBoardTex = createWarningBoardTexture('JUMP!', '#d9481c');
  const jumpBoardMat = new THREE.MeshStandardMaterial({ map: jumpBoardTex, roughness: 0.72 });
  applyCanyonAerialHaze(jumpBoardMat, uniforms, 'jump-board');
  const landBoardTex = createWarningBoardTexture('LANDING', '#3f9b4c');
  const landBoardMat = new THREE.MeshStandardMaterial({ map: landBoardTex, roughness: 0.72 });
  applyCanyonAerialHaze(landBoardMat, uniforms, 'land-board');

  const postGeo = new THREE.CylinderGeometry(0.16, 0.22, 4.4, 7);
  const boardGeo = new THREE.BoxGeometry(1.75, 0.72, 0.12);
  const lanternGeo = new THREE.SphereGeometry(0.22, 8, 6);
  disposables.push(timberMat, flameMat, jumpBoardTex, jumpBoardMat, landBoardTex, landBoardMat, postGeo, boardGeo, lanternGeo);

  for (const jc of path.jumpCrossings) {
    const psTake = path.samplePath(jc.sTakeoff, jc.branch);
    const psLand = path.samplePath(jc.sLand, jc.branch);

    // On linear runs, build the dedicated takeoff kicker ramp mesh (matching getSurfaceInfo's exact u^1.6 curve)
    // and, when forgivingGaps is ON, a solid timber bailout catwalk spanning the open ravine!
    if (!path.isCircuit) {
      if (!jc.hasBailout) {
        const segs = 12;
        const rampPositions: number[] = [];
        const rampTrailInfos: number[] = [];
        const rampIndices: number[] = [];
        const rampHW = Math.min(psTake.halfWidth * 0.92, 4.6);
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const s = jc.sTakeoff - jc.kickerLength + u * jc.kickerLength;
          const psR = path.samplePath(s, jc.branch);
          // Same curve the bike rides (plus 2cm so the ramp's thin leading edge does not z-fight the trail under it)
          const rampY = path.jumpKickerProfile(jc, s, psR.ledgeY, psR.slopeTan).y + 0.02;
          const baseY = psR.ledgeY - 2.4;
          const pLx = psR.trailPos.x - psR.right2D.x * rampHW;
          const pLz = psR.trailPos.z - psR.right2D.z * rampHW;
          const pRx = psR.trailPos.x + psR.right2D.x * rampHW;
          const pRz = psR.trailPos.z + psR.right2D.z * rampHW;
          rampPositions.push(pLx, rampY, pLz, pRx, rampY, pRz, pLx, baseY, pLz, pRx, baseY, pRz);
          rampTrailInfos.push(-0.4, 0.72, 0.4, 0.72, -1.0, 0.0, 1.0, 0.0);
        }
        for (let i = 0; i < segs; i++) {
          const i0 = i * 4;
          const i1 = (i + 1) * 4;
          rampIndices.push(i0, i0 + 1, i1, i0 + 1, i1 + 1, i1);
          rampIndices.push(i0 + 2, i0, i1 + 2, i0, i1, i1 + 2);
          rampIndices.push(i0 + 1, i0 + 3, i1 + 1, i0 + 3, i1 + 3, i1 + 1);
        }
        const last = segs * 4;
        const capBase = rampPositions.length / 3;
        for (let k = 0; k < 4; k++) {
          const vi = (last + k) * 3;
          const ti = (last + k) * 2;
          rampPositions.push(rampPositions[vi], rampPositions[vi + 1], rampPositions[vi + 2]);
          rampTrailInfos.push(rampTrailInfos[ti], 0.0);
        }
        rampIndices.push(capBase, capBase + 1, capBase + 2, capBase + 1, capBase + 3, capBase + 2);
        const rGeo = new THREE.BufferGeometry();
        rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rampPositions, 3));
        rGeo.setAttribute('aTrailInfo', new THREE.Float32BufferAttribute(rampTrailInfos, 2));
        rGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array((rampPositions.length / 3) * 3), 3));
        rGeo.setIndex(rampIndices);
        rGeo.computeVertexNormals();
        disposables.push(rGeo);
        const rMesh = new THREE.Mesh(rGeo, rockMaterial);
        rMesh.castShadow = true;
        rMesh.receiveShadow = true;
        group.add(rMesh);
        solidStructures.push({ sStart: jc.sTakeoff - jc.kickerLength - 3, sEnd: jc.sTakeoff + 3, object: rMesh });
      } else {
        // Forgiving mode: solid timber catwalk deck bridging the side chasm / step-up
        const pA = psTake.trailPos.clone();
        const pB = psLand.trailPos.clone();
        const spanVec = new THREE.Vector3().subVectors(pB, pA);
        const spanLen = Math.max(4, spanVec.length() + 2.5);
        const midPt = new THREE.Vector3().addVectors(pA, pB).multiplyScalar(0.5);
        const catGeo = new THREE.BoxGeometry(5.2, 0.36, spanLen);
        disposables.push(catGeo);
        const catMesh = new THREE.Mesh(catGeo, timberMat);
        catMesh.position.set(midPt.x, midPt.y - 0.18, midPt.z);
        const yaw = Math.atan2(-spanVec.x, -spanVec.z);
        const horiz = Math.max(1, Math.hypot(spanVec.x, spanVec.z));
        const pitch = Math.atan2(spanVec.y, horiz);
        catMesh.rotation.set(pitch, yaw, 0, 'YXZ');
        catMesh.castShadow = true;
        catMesh.receiveShadow = true;
        group.add(catMesh);
        solidStructures.push({ sStart: jc.sTakeoff - 3, sEnd: jc.sLand + 3, object: catMesh });
      }
    }

    // Takeoff flank pylons + crimson JUMP warning boards
    const takeGrp = new THREE.Group();
    takeGrp.position.copy(psTake.trailPos);
    takeGrp.rotation.y = Math.atan2(-psTake.tangent2D.x, -psTake.tangent2D.z);
    const takeW = psTake.halfWidth + 0.5;
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, timberMat);
      post.position.set(side * takeW, jc.kickerHeight + 1.8, 0);
      post.castShadow = true;
      const brd = new THREE.Mesh(boardGeo, jumpBoardMat);
      brd.position.set(side * takeW, jc.kickerHeight + 3.2, 0.16);
      const bulb = new THREE.Mesh(lanternGeo, flameMat);
      bulb.position.set(side * takeW, jc.kickerHeight + 4.1, 0);
      takeGrp.add(post, brd, bulb);
      const wl = bulb.position.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), takeGrp.rotation.y).add(takeGrp.position);
      campLanternPositions.push(wl);
    }
    group.add(takeGrp);
    solidStructures.push({ sStart: jc.sTakeoff - 6, sEnd: jc.sTakeoff + 6, object: takeGrp });

    // Landing catch deck slab + deep anchored cliff buttress following the exact 3D track spline
    // so it matches getSurfaceInfo's exact front lip (jc.sLand - 1.1), slope, curvature & width
    // on both linear runs and circuits (never hovers above descending roads or overhangs gap air!).
    const landGrp = new THREE.Group();
    const deckSegs = 14;
    const buttressH = 18.0;
    const sDeckStart = jc.sLand - 1.1;
    const sDeckEnd = jc.sLand + 11.5;
    const deckPositions: number[] = [];
    const deckTrailInfos: number[] = [];
    const deckIndices: number[] = [];

    const slices: {
      topLx: number;
      topLy: number;
      topLz: number;
      topRx: number;
      topRy: number;
      topRz: number;
      botLx: number;
      botLy: number;
      botLz: number;
      botRx: number;
      botRy: number;
      botRz: number;
    }[] = [];

    for (let i = 0; i <= deckSegs; i++) {
      const u = i / deckSegs;
      const s = sDeckStart + u * (sDeckEnd - sDeckStart);
      const ds = s - jc.sLand;
      const ps = path.samplePath(s, jc.branch);
      const isRockArch = ps.onBridge?.style === 'rock_arch';

      // Flush with physics ground (-0.02m) over the chasm lip (ds = -1.1..+0.15), then gently tuck
      // beneath the full-height sloped terrain / rock arch so the real surface takes over seamlessly
      // with zero floating slab, zero z-fighting, and zero falling through.
      const uTuck = THREE.MathUtils.smoothstep(ds, 0.15, 4.5);
      const dropEdgeInset = uTuck * 0.42;
      const edgeCamber = isRockArch ? 0.14 : 0.0;
      const topY = ps.ledgeY - 0.02 - uTuck * 0.26;
      const dropPad = isRockArch ? 0.24 : 0.14;

      const leftD =
        ps.leftBound === 'wall'
          ? -(ps.halfWidth + 0.95)
          : -Math.max(1.5, ps.halfWidth + dropPad - dropEdgeInset);
      const rightD =
        ps.rightBound === 'wall'
          ? ps.halfWidth + 0.95
          : Math.max(1.5, ps.halfWidth + dropPad - dropEdgeInset);

      const topLy = topY - (ps.leftBound === 'drop' ? edgeCamber : 0);
      const topRy = topY - (ps.rightBound === 'drop' ? edgeCamber : 0);

      // Taper buttress bottom inward on open-gorge drop sides & longitudinally into the cliff below
      const botLeftD = ps.leftBound === 'wall' ? leftD : leftD * 0.65;
      const botRightD = ps.rightBound === 'wall' ? rightD : rightD * 0.65;
      const alongShift = (1.0 - u) * 2.6 - u * 1.2;

      const cx = ps.trailPos.x;
      const cz = ps.trailPos.z;
      const rx = ps.right2D.x;
      const rz = ps.right2D.z;
      const tx = ps.tangent2D.x;
      const tz = ps.tangent2D.z;

      slices.push({
        topLx: cx + rx * leftD,
        topLy,
        topLz: cz + rz * leftD,
        topRx: cx + rx * rightD,
        topRy,
        topRz: cz + rz * rightD,
        botLx: cx + rx * botLeftD + tx * alongShift,
        botLy: topLy - buttressH,
        botLz: cz + rz * botLeftD + tz * alongShift,
        botRx: cx + rx * botRightD + tx * alongShift,
        botRy: topRy - buttressH,
        botRz: cz + rz * botRightD + tz * alongShift,
      });
    }

    // 1. Top surface ribbon (upward normals, trail-deck shading)
    const topBase = 0;
    for (const sl of slices) {
      deckPositions.push(sl.topLx, sl.topLy, sl.topLz, sl.topRx, sl.topRy, sl.topRz);
      deckTrailInfos.push(-0.45, 0.80, 0.45, 0.80);
    }
    for (let i = 0; i < deckSegs; i++) {
      const a = topBase + i * 2;
      deckIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    // 2. Left vertical cliff buttress face (outward -right normals, cliff-rock shading)
    const leftBase = deckPositions.length / 3;
    for (const sl of slices) {
      deckPositions.push(sl.topLx, sl.topLy, sl.topLz, sl.botLx, sl.botLy, sl.botLz);
      deckTrailInfos.push(-1.0, 0.0, -1.0, 0.0);
    }
    for (let i = 0; i < deckSegs; i++) {
      const t0 = leftBase + i * 2;
      deckIndices.push(t0 + 1, t0, t0 + 3, t0, t0 + 2, t0 + 3);
    }

    // 3. Right vertical cliff buttress face (outward +right normals, cliff-rock shading)
    const rightBase = deckPositions.length / 3;
    for (const sl of slices) {
      deckPositions.push(sl.topRx, sl.topRy, sl.topRz, sl.botRx, sl.botRy, sl.botRz);
      deckTrailInfos.push(1.0, 0.0, 1.0, 0.0);
    }
    for (let i = 0; i < deckSegs; i++) {
      const t0 = rightBase + i * 2;
      deckIndices.push(t0, t0 + 1, t0 + 2, t0 + 1, t0 + 3, t0 + 2);
    }

    // 4. Front cliff face cap at sDeckStart (faces -tangent2D toward approaching jumper)
    const s0 = slices[0];
    const frontBase = deckPositions.length / 3;
    deckPositions.push(
      s0.topLx, s0.topLy, s0.topLz,
      s0.topRx, s0.topRy, s0.topRz,
      s0.botLx, s0.botLy, s0.botLz,
      s0.botRx, s0.botRy, s0.botRz
    );
    deckTrailInfos.push(-1.0, 0.0, 1.0, 0.0, -1.0, 0.0, 1.0, 0.0);
    deckIndices.push(frontBase, frontBase + 2, frontBase + 1, frontBase + 2, frontBase + 3, frontBase + 1);

    // 5. Rear cap at sDeckEnd (faces +tangent2D)
    const sN = slices[deckSegs];
    const rearBase = deckPositions.length / 3;
    deckPositions.push(
      sN.topLx, sN.topLy, sN.topLz,
      sN.topRx, sN.topRy, sN.topRz,
      sN.botLx, sN.botLy, sN.botLz,
      sN.botRx, sN.botRy, sN.botRz
    );
    deckTrailInfos.push(-1.0, 0.0, 1.0, 0.0, -1.0, 0.0, 1.0, 0.0);
    deckIndices.push(rearBase, rearBase + 1, rearBase + 2, rearBase + 1, rearBase + 3, rearBase + 2);

    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPositions, 3));
    deckGeo.setAttribute('aTrailInfo', new THREE.Float32BufferAttribute(deckTrailInfos, 2));
    deckGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array((deckPositions.length / 3) * 3), 3));
    deckGeo.setIndex(deckIndices);
    deckGeo.computeVertexNormals();
    disposables.push(deckGeo);
    const deck = new THREE.Mesh(deckGeo, rockMaterial);
    deck.receiveShadow = true;
    deck.castShadow = true;
    landGrp.add(deck);

    const psPost = path.samplePath(jc.sLand + 1.2, jc.branch);
    const postGrp = new THREE.Group();
    postGrp.position.copy(psPost.trailPos);
    postGrp.rotation.y = Math.atan2(-psPost.tangent2D.x, -psPost.tangent2D.z);
    for (const side of [-1, 1] as const) {
      const bound = side < 0 ? psPost.leftBound : psPost.rightBound;
      const postD = side * (bound === 'wall' ? Math.max(2.0, psPost.halfWidth - 0.45) : psPost.halfWidth - 0.15);
      const post = new THREE.Mesh(postGeo, timberMat);
      post.position.set(postD, 1.8, 0);
      post.castShadow = true;
      const brd = new THREE.Mesh(boardGeo, landBoardMat);
      brd.position.set(postD, 3.3, 0.2);
      const bulb = new THREE.Mesh(lanternGeo, flameMat);
      bulb.position.set(postD, 4.15, 0);
      postGrp.add(post, brd, bulb);
      const wl = bulb.position.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), postGrp.rotation.y).add(postGrp.position);
      campLanternPositions.push(wl);
    }
    landGrp.add(postGrp);
    group.add(landGrp);
    solidStructures.push({ sStart: jc.sLand - 6, sEnd: jc.sLand + 16, object: landGrp });
  }
}

/** Builds towering stratified sandstone river monolith spires inside 180-deg canyon horseshoe turns. */
function buildCircuitMonoliths(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  strataCol: StrataColumn,
  disposables: { dispose: () => void }[]
): void {
  if (path.monoliths.length === 0) return;
  for (let i = 0; i < path.monoliths.length; i++) {
    const m = path.monoliths[i];
    const geo = new THREE.CylinderGeometry(m.radius * 0.42, m.radius * 1.15, m.height, 22, 16, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const vx = pos.getX(v);
      const vy = pos.getY(v);
      const vz = pos.getZ(v);
      // Float32 positions put the base ring a hair below 0, and Math.pow of a negative base is NaN
      const hNorm = THREE.MathUtils.clamp((vy + m.height * 0.5) / m.height, 0, 1);
      const r = Math.hypot(vx, vz);
      if (r > 0.05) {
        const ang = Math.atan2(vz, vx);
        const st = computeStrataCoord(m.pos.x + vx, m.baseY + vy + m.height * 0.5, m.pos.z + vz, path.strataMaxY);
        const retreat = strataCol.strataWallProfile(hNorm, path.noise.noise2D(Math.cos(ang) * 2 + i * 5, hNorm * 3), st);
        // A straight extrusion of one outline reads as a can: taper the spire, let its outline wander with height
        // and drop the cap's rim a little below its centre, so the top is a worn crown rather than a flat disc
        const taper = 1 - 0.36 * Math.pow(hNorm, 1.6);
        const lobes = path.noise.ridgeNoise2D(Math.cos(ang) * 2.8 + hNorm * 1.9, Math.sin(ang) * 2.8 + i + hNorm * 2.6);
        const chips = path.noise.noise2D(Math.cos(ang) * 6.5 + i * 3, Math.sin(ang) * 6.5 + hNorm * 5);
        const targetR = m.radius * taper * (1.15 - retreat * 0.72) * (0.8 + lobes * 0.38 + chips * 0.08);
        pos.setX(v, (vx / r) * targetR);
        pos.setZ(v, (vz / r) * targetR);
        if (hNorm > 0.999) {
          const rimDrop = 0.065 + 0.045 * (0.5 + 0.5 * path.noise.noise2D(Math.cos(ang) * 3.1 + i, Math.sin(ang) * 3.1));
          pos.setY(v, vy - m.height * rimDrop);
        }
      } else if (hNorm > 0.999) {
        pos.setY(v, vy - m.height * 0.05);
      }
    }
    const cnt = pos.count;
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(new Float32Array(cnt * 2).fill(-1.2), 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array(cnt * 3), 3));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    disposables.push(geo);

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.position.set(m.pos.x, m.baseY + m.height * 0.5, m.pos.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    solidStructures.push({ sStart: 0, sEnd: path.totalLength, object: mesh });
  }
}

/**
 * Dynamic Lap 2 / Lap 3 Circuit Mutation visuals:
 * - Lap 2+: Fresh rockfall boulders appear visibly on the track at minLap === 2 hazard spots
 * - Lap 3 (when mutating bridge collapsed): Emergency timber launch ramp + flashing BRIDGE OUT sign at the broken abutment!
 */
function buildLapMutationProps(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  disposables: { dispose: () => void }[]
): { setLap: (lap: number) => void } {
  const lap2Group = new THREE.Group();
  lap2Group.visible = false;
  const lap3Group = new THREE.Group();
  lap3Group.visible = false;

  const lap2Boulders = path.layout.hazards.filter((h) => h.kind === 'boulder' && (h.minLap ?? 1) >= 2);
  if (lap2Boulders.length > 0) {
    const baseRock = new THREE.DodecahedronGeometry(1.0, 1);
    const cnt = baseRock.attributes.position.count;
    baseRock.setAttribute('aTrailInfo', new THREE.BufferAttribute(new Float32Array(cnt * 2).fill(-1.1), 2));
    baseRock.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array(cnt * 3), 3));
    disposables.push(baseRock);
    for (const h of lap2Boulders) {
      const ps = path.samplePath(h.s, 'main');
      const mesh = new THREE.Mesh(baseRock, rockMaterial);
      mesh.position.set(ps.trailPos.x + ps.right2D.x * h.d, ps.ledgeY + h.height * 0.36, ps.trailPos.z + ps.right2D.z * h.d);
      mesh.scale.set(h.halfSpan * 1.1, h.height * 0.65, h.halfSpan * 1.05);
      mesh.rotation.set(h.id * 0.7, h.id * 1.3, h.id * 0.4);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      lap2Group.add(mesh);
    }
    group.add(lap2Group);
  }

  const collapsedIdsToBuild: number[] = [];
  if (path.isCircuit && path.mutatingBridgeId !== null) {
    collapsedIdsToBuild.push(path.mutatingBridgeId);
  } else if (!path.isCircuit && path.collapsedBridgeIds.size > 0) {
    for (const id of path.collapsedBridgeIds) collapsedIdsToBuild.push(id);
    lap3Group.visible = true;
  }

  if (collapsedIdsToBuild.length > 0) {
    const timberMat = new THREE.MeshStandardMaterial({
      map: uniforms.planks.map,
      normalMap: uniforms.planks.normalMap,
      color: 0xb8865c,
      roughness: 0.9,
    });
    applyCanyonAerialHaze(timberMat, uniforms, 'mut-ramp-timber');
    const warnTex = createWarningBoardTexture('BRIDGE OUT!', '#c92a1e');
    const warnMat = new THREE.MeshStandardMaterial({ map: warnTex, roughness: 0.72 });
    applyCanyonAerialHaze(warnMat, uniforms, 'mut-warn');
    const signGeo = new THREE.BoxGeometry(2.6, 0.95, 0.12);
    disposables.push(timberMat, warnTex, warnMat, signGeo);

    for (const brId of collapsedIdsToBuild) {
      const br = path.bridges.find((b) => b.id === brId);
      if (!br) continue;
      const { sRampStart, sGapStart, sGapEnd } = path.getCollapsedBridgeGap(br);
      // The gap is laid out along s, which runs far shorter than the deck on a bridge: size the meshes in world metres
      const worldDist = (sA: number, sB: number) => path.samplePath(sA, br.branch).trailPos.distanceTo(path.samplePath(sB, br.branch).trailPos);
      const rampLen = Math.max(1, worldDist(sRampStart, sGapStart));
      const psRamp = path.samplePath((sRampStart + sGapStart) * 0.5, br.branch);
      const rampGeo = new THREE.BoxGeometry(br.deckHalfWidth * 1.9, 0.35, rampLen);
      disposables.push(rampGeo);

      if (!path.forgivingGaps) {
        const ramp = new THREE.Mesh(rampGeo, timberMat);
        ramp.position.set(psRamp.trailPos.x, psRamp.ledgeY + 1.25, psRamp.trailPos.z);
        ramp.rotation.set(0.28, Math.atan2(-psRamp.tangent2D.x, -psRamp.tangent2D.z), 0, 'YXZ');
        ramp.castShadow = true;
        ramp.receiveShadow = true;
        lap3Group.add(ramp);
      } else {
        // Forgiving mode: narrow 2.6m center timber catwalk spanning the 20m blown-out center hole
        const catLen = Math.max(4, worldDist(sGapStart, sGapEnd) + 1.2);
        const psMid = path.samplePath((sGapStart + sGapEnd) * 0.5, br.branch);
        const catGeo = new THREE.BoxGeometry(2.6, 0.24, catLen);
        disposables.push(catGeo);
        const catwalk = new THREE.Mesh(catGeo, timberMat);
        catwalk.position.set(psMid.trailPos.x, psMid.ledgeY - 0.12, psMid.trailPos.z);
        catwalk.rotation.set(Math.atan(psMid.slopeTan), Math.atan2(-psMid.tangent2D.x, -psMid.tangent2D.z), 0, 'YXZ');
        catwalk.castShadow = true;
        catwalk.receiveShadow = true;
        lap3Group.add(catwalk);
      }

      const psWarn = path.samplePath(path.advanceS(sRampStart, -10), br.branch);
      const sign = new THREE.Mesh(signGeo, warnMat);
      sign.position.set(psWarn.trailPos.x, psWarn.ledgeY + 3.4, psWarn.trailPos.z);
      sign.rotation.y = Math.atan2(-psWarn.tangent2D.x, -psWarn.tangent2D.z);
      lap3Group.add(sign);
    }
    group.add(lap3Group);
  }

  return {
    setLap(lap: number) {
      lap2Group.visible = lap >= 2;
      lap3Group.visible = (!path.isCircuit || lap >= 3) && path.collapsedBridgeIds.size > 0;
    },
  };
}

/**
 * Builds horizon silhouettes coupled to the biome:
 * - Desert canyons: flat-topped stepped plateau sandstone buttes, temples & mesas
 * - Alpine Gorge: serrated Dolomite horns & pyramidal glacial peaks
 * - Himalaya: colossal 8,000m-scale arête massifs with wind-blown summit snow plumes
 */
function buildHorizonMesas(
  path: CanyonPath,
  mesaMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  theme: CanyonTheme,
  strataCol: StrataColumn,
  disposables: { dispose: () => void }[]
): void {
  const endSample = path.samplePath(path.totalLength);
  const startSample = path.samplePath(0);
  const anchorX = (startSample.riverCenter.x + endSample.riverCenter.x) * 0.5;
  const anchorZ = endSample.riverCenter.z;
  const isCanonical = path.seed.trim().toUpperCase() === 'KAIBAB-402';
  const isAlpinePeaks = theme.mesaStyle === 'alpine_peak';
  const isHimalayaMassifs = theme.mesaStyle === 'himalaya_massif';
  const isMountainHorizon = isAlpinePeaks || isHimalayaMassifs;
  const mesaRng = new SeededRandom(`${path.seed}-mesas-v2`);

  // Glaciated multi-arête alpine & Himalayan mountain massif builder (realistic 36..48 deg slopes & high-poly ridges)
  const createMountainPeak = (
    rBase: number,
    height: number,
    elongationX: number,
    yaw: number,
    seedOffset: number,
    isHimalaya: boolean
  ): THREE.Mesh => {
    const radSegs = IS_MOBILE_LITE ? 44 : 64;
    const hSegs = IS_MOBILE_LITE ? 30 : 44;
    const geo = new THREE.CylinderGeometry(0.001, rBase, height, radSegs, hSegs, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const areteCount = isHimalaya
      ? 3 + (Math.floor(hash11(seedOffset + 1.9) * 2) % 2)
      : 4 + (Math.floor(hash11(seedOffset + 3.1) * 2) % 2);
    const aretePhase = hash11(seedOffset + 7.7) * Math.PI * 2;
    const ridgeLeanX = (hash11(seedOffset + 11.3) - 0.5) * rBase * (isHimalaya ? 0.14 : 0.11);
    const ridgeLeanZ = (hash11(seedOffset + 15.7) - 0.5) * rBase * (isHimalaya ? 0.14 : 0.11);

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const hNorm = Math.max(0, Math.min(1, (vy + height * 0.5) / height));
      const rad = Math.hypot(vx, vz);

      if (rad > 0.0002 && hNorm < 0.999) {
        const ang = Math.atan2(vz, vx);
        // Broad glacial apron tapering steadily into natural 36..48 deg pyramidal mountain faces
        const slopeExp = isHimalaya ? 0.96 : 0.91;
        const baseApron = 1.0 + Math.pow(1.0 - hNorm, 2.6) * 0.22;
        const profileTaper = Math.pow(1.0 - hNorm, slopeExp) * baseApron;
        // Coherent radiating arête ribs with realistic shallow glacial cirque bowls (no hourglass pinching!)
        const areteWave = Math.abs(
          Math.cos(ang * (areteCount * 0.5) + aretePhase + Math.sin(hNorm * 2.1) * 0.22)
        );
        const areteRib = Math.pow(areteWave, isHimalaya ? 1.65 : 1.50);
        const cirqueScoop = 1.0 - (1.0 - areteRib) * (0.16 + 0.18 * Math.sin(hNorm * Math.PI));
        // Broad sculptural mountain flanks + subtle rock buttresses
        const flankMacro =
          0.90 +
          path.noise.fbm2D(Math.cos(ang) * 1.85 + seedOffset, hNorm * 2.1 + Math.sin(ang) * 1.6, 3) *
            (isHimalaya ? 0.24 : 0.22);
        const ridgeRib =
          0.94 +
          path.noise.fbm2D(Math.cos(ang) * 3.8 + seedOffset * 1.7, hNorm * 3.4 - Math.sin(ang) * 3.2, 2) * 0.14;
        const targetRad = rBase * profileTaper * cirqueScoop * flankMacro * ridgeRib;
        const scale = targetRad / rad;
        // Gentle elongation along the massif's main ridge axis (tapering smoothly to a clean summit ridge, zero stump!)
        const crestElong = elongationX * (1.0 + Math.sin(hNorm * Math.PI) * (isHimalaya ? 0.26 : 0.20));
        const nx = vx * scale * crestElong + ridgeLeanX * Math.pow(hNorm, 1.3);
        const nz = vz * scale + ridgeLeanZ * Math.pow(hNorm, 1.3);
        const rx = nx * cosY - nz * sinY;
        const rz = nx * sinY + nz * cosY;
        // Continuous ridge-shoulder undulation that fades smoothly to 0 at the apex (zero volcano-chimney cap!)
        const crestEnv = hNorm > 0.45 ? Math.sin(((hNorm - 0.45) / 0.55) * Math.PI) : 0;
        const crestUndulate =
          crestEnv > 0.001
            ? path.noise.fbm2D(Math.cos(ang) * 2.4 + seedOffset, Math.sin(ang) * 2.4 + hNorm * 1.4, 2) *
              height *
              0.032 *
              crestEnv
            : 0;
        pos.setXYZ(i, rx, vy + crestUndulate, rz);
      } else if (hNorm > 0.5) {
        // Exact apex point aligned smoothly with the ridge lean (zero vertical jump or flat disk!)
        const rx = ridgeLeanX * cosY - ridgeLeanZ * sinY;
        const rz = ridgeLeanX * sinY + ridgeLeanZ * cosY;
        pos.setXYZ(i, rx, vy, rz);
      }
    }

    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    disposables.push(geo);
    return new THREE.Mesh(geo, mesaMaterial);
  };

  // Wind-blown Everest/Himalaya summit snow-plume banner shader (soft streaming ice-crystal banner off high peaks)
  let plumeMat: THREE.ShaderMaterial | null = null;
  if (isHimalayaMassifs) {
    plumeMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: uniforms.uTime,
        uSunDir: uniforms.uSunDir,
        uHazeCoolColor: uniforms.uHazeCoolColor,
        uHazeWarmColor: uniforms.uHazeWarmColor,
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 p = position;
          float billow = sin(uv.x * 7.5 - uTime * 1.45 + position.z * 0.01) * (14.0 * uv.x)
                       + cos(uv.x * 13.0 - uTime * 2.3) * (6.0 * uv.x);
          p.y += billow + uv.x * uv.x * 26.0;
          p.z += sin(uv.x * 5.2 - uTime * 1.1) * (18.0 * uv.x);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uHazeCoolColor;
        uniform vec3 uHazeWarmColor;
        varying vec2 vUv;
        float phash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float pnoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(phash(i), phash(i + vec2(1.0, 0.0)), f.x), mix(phash(i + vec2(0.0, 1.0)), phash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        void main() {
          vec2 q = vec2(vUv.x * 3.6 - uTime * 0.24, vUv.y * 2.4);
          float wisp = pnoise(q) * 0.62 + pnoise(q * 2.3 + vec2(4.1, 1.7)) * 0.38;
          float head = smoothstep(0.0, 0.14, vUv.x);
          float tail = 1.0 - smoothstep(0.32, 1.0, vUv.x);
          float edgeY = 1.0 - smoothstep(0.18, 0.50, abs(vUv.y - 0.5));
          float alpha = head * tail * edgeY * smoothstep(0.28, 0.82, wisp) * 0.44;
          if (alpha < 0.01) discard;
          vec3 col = mix(uHazeCoolColor * 1.15, mix(vec3(0.96, 0.98, 1.0), uHazeWarmColor, 0.25), 0.72);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    disposables.push(plumeMat);
  }

  const BUTTE_SEGS = 36;
  const butteSpanM = Math.max(180.0, path.strataMaxY);
  const butteHardnessAt = (t: number): number => strataCol.sampleFormationHardness(t);
  // The column's cliff-and-apron stack on a lathe whose rings sit on the major contacts (ButteProfile.ts), with a
  // debris skirt round the foot. Rings follow the strata dip, so each step lands on its colour band from every side.
  const createSteppedButte = (
    worldX: number,
    worldZ: number,
    rTop: number,
    rBot: number,
    height: number,
    elongationX: number,
    yaw: number,
    seedOffset: number
  ): THREE.Mesh => {
    const baseY = -10.0;
    const dipCentre = computeStrataDipOffset(worldX, worldZ);
    const prof = buildButteProfile({
      height,
      rBot,
      rTop,
      skirtFrac: 0.1 + hash11(seedOffset + 5.3) * 0.15,
      baseY,
      dipCentre,
      spanM: butteSpanM,
      formations: strataCol.formations,
      hardnessAt: butteHardnessAt,
      seed: seedOffset,
    });
    const rings = prof.y.length;
    const pos = new Float32Array((rings * BUTTE_SEGS + 1) * 3);

    const shears = [
      { ax: 1, az: 0.22, cut: 0.78 },
      { ax: -0.92, az: 0.38, cut: 0.74 },
      { ax: 0.18, az: 1.0, cut: 0.76 },
      { ax: -0.26, az: -0.96, cut: 0.79 },
      { ax: 0.76, az: -0.66, cut: 0.81 },
      { ax: -0.72, az: -0.70, cut: 0.77 },
    ];
    const shearLimit = shears.map((sh, k) => sh.cut * 0.92 + hash11(seedOffset + k * 3.1) * 0.14);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const halfH = height * 0.5;

    for (let a = 0; a < BUTTE_SEGS; a++) {
      const ang = (a / BUTTE_SEGS) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // Buttress ribs: one radial factor per direction, so they run the full height like jointed cliff faces.
      const fluting = 0.9 + path.noise.ridgeNoise2D(ca * 3.6 + seedOffset, sa * 3.6) * 0.34;
      for (let j = 0; j < rings; j++) {
        const targetRad = prof.r[j];
        let nx = ca * targetRad * fluting * elongationX;
        let nz = sa * targetRad * fluting;
        if (prof.stack[j] > 0) {
          // Planar vertical joints cut the cliff stack into faceted faces
          for (let k = 0; k < shears.length; k++) {
            const sh = shears[k];
            const limit = targetRad * (k % 2 === 0 ? elongationX : 1.0) * shearLimit[k];
            const lenA = Math.hypot(sh.ax, sh.az);
            const dot = (nx * sh.ax + nz * sh.az) / lenA;
            if (dot > limit) {
              const push = dot - limit;
              nx -= (sh.ax / lenA) * push * 0.92;
              nz -= (sh.az / lenA) * push * 0.92;
            }
          }
        }
        const rx = nx * cosY - nz * sinY;
        const rz = nx * sinY + nz * cosY;
        const dipShift =
          prof.follow[j] > 0 ? (dipCentre - computeStrataDipOffset(worldX + rx, worldZ + rz)) * prof.follow[j] : 0;
        const v = (j * BUTTE_SEGS + a) * 3;
        pos[v] = rx;
        pos[v + 1] = prof.y[j] + dipShift - halfH;
        pos[v + 2] = rz;
      }
    }
    // Table-top centre with a little caprock relief
    const c = rings * BUTTE_SEGS;
    pos[c * 3] = 0;
    pos[c * 3 + 1] = prof.y[rings - 1] + (hash11(seedOffset) - 0.5) * 2.5 - halfH;
    pos[c * 3 + 2] = 0;

    const idx = new Uint16Array((rings - 1) * BUTTE_SEGS * 6 + BUTTE_SEGS * 3);
    let o = 0;
    for (let j = 0; j + 1 < rings; j++) {
      for (let a = 0; a < BUTTE_SEGS; a++) {
        const i0 = j * BUTTE_SEGS + a;
        const i1 = j * BUTTE_SEGS + ((a + 1) % BUTTE_SEGS);
        const i2 = i0 + BUTTE_SEGS;
        const i3 = i1 + BUTTE_SEGS;
        idx[o++] = i0;
        idx[o++] = i2;
        idx[o++] = i1;
        idx[o++] = i1;
        idx[o++] = i2;
        idx[o++] = i3;
      }
    }
    const top = (rings - 1) * BUTTE_SEGS;
    for (let a = 0; a < BUTTE_SEGS; a++) {
      idx[o++] = top + a;
      idx[o++] = c;
      idx[o++] = top + ((a + 1) % BUTTE_SEGS);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    disposables.push(geo);
    return new THREE.Mesh(geo, mesaMaterial);
  };

  // Stepped canyon buttes, hoodoo spires & table mesas:
  // Every cluster is explicitly pushed strictly outside the playable canyon corridor (+360m buffer) across all seeds!
  const rawButteSpecs: { wx: number; wz: number; baseR: number; topRatio: number; h: number; elong: number; yaw: number }[] = [];

  if (isCanonical) {
    rawButteSpecs.push(
      {
        wx: path.samplePath(900, 'main').riverCenter.x - 1040,
        wz: path.samplePath(900, 'main').riverCenter.z,
        baseR: 210,
        topRatio: 0.45,
        h: 745,
        elong: 1.35,
        yaw: 0.4,
      },
      {
        wx: path.samplePath(1460, 'main').riverCenter.x + 1120,
        wz: path.samplePath(1460, 'main').riverCenter.z,
        baseR: 255,
        topRatio: 0.48,
        h: 775,
        elong: 1.45,
        yaw: -0.5,
      },
      {
        wx: path.samplePath(2020, 'main').riverCenter.x - 1080,
        wz: path.samplePath(2020, 'main').riverCenter.z,
        baseR: 265,
        topRatio: 0.44,
        h: 790,
        elong: 1.30,
        yaw: 0.8,
      },
      { wx: anchorX + 620, wz: anchorZ - 820, baseR: 350, topRatio: 0.52, h: 710, elong: 1.55, yaw: -0.3 },
      { wx: anchorX - 640, wz: anchorZ - 1180, baseR: 390, topRatio: 0.50, h: 700, elong: 1.50, yaw: 0.6 },
      { wx: anchorX + 120, wz: anchorZ - 1960, baseR: 500, topRatio: 0.54, h: 720, elong: 1.65, yaw: 0.15 }
    );
  } else {
    const pickStyleDims = (isFar: boolean) => {
      if (theme.mesaStyle === 'himalaya_massif') {
        return {
          baseR: isFar ? mesaRng.range(1150, 1600) : mesaRng.range(880, 1240),
          topRatio: 0.03,
          h: isFar ? mesaRng.range(1340, 1740) : mesaRng.range(1180, 1520),
          elong: mesaRng.range(1.26, 1.68),
        };
      }
      if (theme.mesaStyle === 'alpine_peak') {
        return {
          baseR: isFar ? mesaRng.range(860, 1220) : mesaRng.range(680, 960),
          topRatio: 0.035,
          h: isFar ? mesaRng.range(960, 1260) : mesaRng.range(880, 1140),
          elong: mesaRng.range(1.22, 1.62),
        };
      }
      if (theme.mesaStyle === 'spire') {
        return {
          baseR: isFar ? mesaRng.range(240, 390) : mesaRng.range(165, 255),
          topRatio: mesaRng.range(0.24, 0.38),
          h: isFar ? mesaRng.range(720, 860) : mesaRng.range(760, 895),
          elong: mesaRng.range(1.12, 1.42),
        };
      }
      if (theme.mesaStyle === 'mesa') {
        return {
          baseR: isFar ? mesaRng.range(360, 540) : mesaRng.range(245, 340),
          topRatio: mesaRng.range(0.55, 0.70),
          h: isFar ? mesaRng.range(640, 740) : mesaRng.range(680, 780),
          elong: mesaRng.range(1.42, 1.88),
        };
      }
      return {
        baseR: isFar ? mesaRng.range(310, 490) : mesaRng.range(200, 290),
        topRatio: mesaRng.range(0.42, 0.55),
        h: isFar ? mesaRng.range(700, 810) : mesaRng.range(740, 860),
        elong: mesaRng.range(1.25, 1.65),
      };
    };

    const flankCount = isMountainHorizon ? mesaRng.int(5, 6) : mesaRng.int(3, 4);
    const startSide = mesaRng.chance(0.5) ? -1 : 1;
    const spanLen = Math.max(400, path.canyonLength);
    for (let i = 0; i < flankCount; i++) {
      const sPos = path.isRingCanyon
        ? ((i + 0.5) / flankCount) * spanLen
        : Math.min(spanLen - 60, Math.max(80, (i + 0.5) * (spanLen / flankCount) + mesaRng.range(-90, 90)));
      const side = path.isRingCanyon ? 1 : i % 2 === 0 ? startSide : -startSide;
      const dwM = path.sampleExtendedDualWall(sPos);
      const dims = pickStyleDims(false);
      const flankDist = isHimalayaMassifs
        ? mesaRng.range(1750, 2350)
        : isAlpinePeaks
          ? mesaRng.range(1420, 1920)
          : mesaRng.range(980, 1260);
      rawButteSpecs.push({
        wx: dwM.riverCenter.x + dwM.riverRight2D.x * side * flankDist,
        wz: dwM.riverCenter.z + dwM.riverRight2D.z * side * flankDist,
        ...dims,
        yaw: mesaRng.range(-Math.PI, Math.PI),
      });
    }

    const farCount = isMountainHorizon ? mesaRng.int(4, 5) : mesaRng.int(2, 3);
    for (let i = 0; i < farCount; i++) {
      const dims = pickStyleDims(true);
      const xSpread =
        farCount === 2
          ? i === 0
            ? -560
            : 580
          : (i - (farCount - 1) * 0.5) * (isHimalayaMassifs ? 960 : isAlpinePeaks ? 820 : 580);
      rawButteSpecs.push({
        wx: anchorX + xSpread + mesaRng.range(-260, 260),
        wz: anchorZ - ((isHimalayaMassifs ? 1320 : isAlpinePeaks ? 1080 : 760) + i * 480 + mesaRng.range(0, 280)),
        ...dims,
        yaw: mesaRng.range(-Math.PI, Math.PI),
      });
    }
  }

  // Hard geometric clearance guard: verify every butte cluster (including its flanking sub-buttes) stays >= 360m
  // clear of every playable & downstream canyon bend point across all seeds!
  const enforceCorridorClearance = (wx: number, wz: number, clusterMaxR: number): [number, number] => {
    const minClear = clusterMaxR + 360;
    let cx = wx;
    let cz = wz;
    const sMaxClear = path.canyonLength + path.downstreamLength;
    for (let iter = 0; iter < 5; iter++) {
      let worstDist = Infinity;
      let nearX = 0;
      let nearZ = 0;
      for (let s = -path.upstreamLength; s <= sMaxClear; s += 30) {
        const dw = path.sampleExtendedDualWall(s);
        for (const pt of [dw.leftPos, dw.rightPos, dw.riverCenter]) {
          const d = Math.hypot(cx - pt.x, cz - pt.z);
          if (d < worstDist) {
            worstDist = d;
            nearX = pt.x;
            nearZ = pt.z;
          }
        }
      }
      if (worstDist >= minClear) break;
      const dx = cx - nearX;
      const dz = cz - nearZ;
      const len = Math.hypot(dx, dz) || 1;
      const push = minClear - worstDist + 20;
      cx += (dx / len) * push;
      cz += (dz / len) * push;
    }
    return [cx, cz];
  };

  for (let m = 0; m < rawButteSpecs.length; m++) {
    const spec = rawButteSpecs[m];
    const clusterMaxR = isMountainHorizon
      ? spec.baseR * 0.92
      : spec.baseR * Math.max(spec.elong, 1.35) * 1.35 + spec.baseR * 0.65;
    const [wx, wz] = enforceCorridorClearance(spec.wx, spec.wz, clusterMaxR);
    const cluster = new THREE.Group();
    cluster.position.set(wx, -10, wz);

    const main = isMountainHorizon
      ? createMountainPeak(spec.baseR, spec.h, spec.elong, spec.yaw, m * 17.3, isHimalayaMassifs)
      : createSteppedButte(
          wx,
          wz,
          spec.baseR * spec.topRatio,
          spec.baseR,
          spec.h,
          spec.elong,
          spec.yaw,
          m * 17.3
        );
    main.position.y = spec.h * 0.5;
    cluster.add(main);

    if (isHimalayaMassifs && plumeMat && spec.h > 1220) {
      // Wind-whipped snow plume streaming off towering 8,000m-style summit crests
      const plumeW = spec.baseR * 0.72;
      const plumeH = spec.h * 0.13;
      const plumeGeo = new THREE.PlaneGeometry(plumeW, plumeH, 16, 2);
      plumeGeo.translate(plumeW * 0.5, 0, 0);
      disposables.push(plumeGeo);
      const plumeMesh = new THREE.Mesh(plumeGeo, plumeMat);
      plumeMesh.position.set(0, spec.h * 0.99, 0);
      plumeMesh.rotation.y = 0.35 + (m % 3) * 0.12;
      plumeMesh.renderOrder = 3;
      cluster.add(plumeMesh);
    }

    // Flanking shoulder massifs connected along the ridge strike (or stepped temple shoulders for canyons)
    const subCount = isMountainHorizon ? 3 : 2;
    for (let k = 0; k < subCount; k++) {
      const ang = isMountainHorizon
        ? spec.yaw + (k === 0 ? 0.18 : k === 1 ? Math.PI - 0.22 : Math.PI * 0.55)
        : spec.yaw + (k / subCount) * Math.PI * 2 + 0.45;
      const subH = spec.h * (isMountainHorizon ? 0.64 + (k % 2) * 0.14 : 0.52 + k * 0.16);
      const offDist = spec.baseR * (isMountainHorizon ? (k < 2 ? 0.56 : 0.48) : 0.58);
      const offX = Math.cos(ang) * offDist;
      const offZ = Math.sin(ang) * offDist;
      const sub = isMountainHorizon
        ? createMountainPeak(spec.baseR * 0.76, subH, 1.32, ang, m * 17.3 + k * 6.1, isHimalayaMassifs)
        : createSteppedButte(
            wx + offX,
            wz + offZ,
            spec.baseR * 0.28,
            spec.baseR * 0.64,
            subH,
            1.25,
            ang,
            m * 17.3 + k * 6.1
          );
      sub.position.set(offX, subH * 0.5, offZ);
      cluster.add(sub);
    }

    cluster.userData.skipFarCascade = true;
    group.add(cluster);
  }

  // Stepped far horizon escarpment, all the way round: bends, jumps & the view back over the start can face any way
  const firstS = -path.upstreamLength;
  const lastS = path.canyonLength + path.downstreamLength;
  const first = path.sampleExtendedDualWall(firstS).riverCenter;
  const last = path.sampleExtendedDualWall(lastS).riverCenter;
  const centerX = path.isRingCanyon && path.mesaCenter ? path.mesaCenter.x : (first.x + last.x) / 2;
  const centerZ = path.isRingCanyon && path.mesaCenter ? path.mesaCenter.z : (first.z + last.z) / 2;
  let canyonRadius = 0;
  for (let s = firstS; s <= lastS; s += 60) {
    const { riverCenter } = path.sampleExtendedDualWall(s);
    canyonRadius = Math.max(canyonRadius, Math.hypot(riverCenter.x - centerX, riverCenter.z - centerZ));
  }
  const rimRadius = canyonRadius + (isHimalayaMassifs ? 4600 : isAlpinePeaks ? 4100 : 3800);
  const rimCols = Math.round((Math.PI * 2 * rimRadius) / (isMountainHorizon ? (IS_MOBILE_LITE ? 74 : 54) : 95));
  const rimRows = isMountainHorizon ? (IS_MOBILE_LITE ? 16 : 22) : 12;
  const rimPos = new Float32Array(rimCols * rimRows * 3);
  const rimIdx: number[] = [];
  const smoothHorizonRidge = (v: number, eps: number): number => {
    const top = Math.sqrt(1.0 + eps * eps);
    return Math.max(0, Math.min(1, (top - Math.sqrt(v * v + eps * eps)) / (top - eps)));
  };
  for (let c = 0; c < rimCols; c++) {
    // The last column lands on the first, so the ring closes
    const angle = ((c % (rimCols - 1)) / (rimCols - 1)) * Math.PI * 2;
    const dirX = Math.sin(angle);
    const dirZ = -Math.cos(angle);
    const baseR = rimRadius + Math.sin(angle * 7) * 340 + Math.cos(angle * 11 + 1.3) * 180;
    const rimX = centerX + dirX * baseR;
    const rimZ = centerZ + dirZ * baseR;
    let crestH: number;
    if (isHimalayaMassifs) {
      // Broad monumental 360-deg Himalayan summit skyline (960..1620m glaciated massifs & high cols)
      const rMain = Math.pow(smoothHorizonRidge(path.noise.noise2D(rimX / 1950, rimZ / 1950), 0.14), 1.28);
      const rSub =
        Math.pow(smoothHorizonRidge(path.noise.noise2D(rimX / 920 + 7.3, rimZ / 920 - 4.1), 0.18), 1.25) *
        (0.35 + 0.65 * rMain);
      const swell = path.noise.fbm2D(rimX / 1350 + 2.1, rimZ / 1350 - 5.4, 3);
      crestH = 900 + rMain * 460 + rSub * 165 + swell * 120;
    } else if (isAlpinePeaks) {
      // Sweeping Swiss/Dolomite Alpine horizon range (680..1180m pyramidal peaks & broad passes)
      const rMain = Math.pow(smoothHorizonRidge(path.noise.noise2D(rimX / 1650, rimZ / 1650), 0.16), 1.24);
      const rSub =
        Math.pow(smoothHorizonRidge(path.noise.noise2D(rimX / 780 + 3.1, rimZ / 780 + 9.4), 0.20), 1.20) *
        (0.35 + 0.65 * rMain);
      const swell = path.noise.fbm2D(rimX / 1100 - 3.7, rimZ / 1100 + 4.2, 3);
      crestH = 660 + rMain * 340 + rSub * 125 + swell * 85;
    } else {
      crestH =
        path.strataMaxY +
        theme.rimHeightOffset * 0.85 +
        path.noise.ridgeNoise2D(rimX / 870, rimZ / 870) * 85 +
        path.noise.fbm2D(rimX / 460, rimZ / 460, 3) * 45;
    }

    for (let r = 0; r < rimRows; r++) {
      const u = r / (rimRows - 1);
      const wyBase = -28 + u * (crestH + 28);
      const retreat = isMountainHorizon
        ? Math.pow(u, isHimalayaMassifs ? 0.90 : 0.94)
        : strataCol.strataWallProfile(
            u,
            0,
            computeStrataCoord(rimX, Math.min(path.strataMaxY - 5, Math.max(0, wyBase)), rimZ, path.strataMaxY)
          );
      const slopeSpan = isHimalayaMassifs ? 2050 : isAlpinePeaks ? 1520 : 420;
      const radBase = baseR - (1.0 - retreat) * slopeSpan;
      // Add subtle 3D flank spurs & glacial valleys down the face of the far mountain range
      const flankEnv = isMountainHorizon ? Math.sin(u * Math.PI) : 0;
      const vxBase = centerX + dirX * radBase;
      const vzBase = centerZ + dirZ * radBase;
      const spurOffset =
        flankEnv > 0.001
          ? path.noise.fbm2D(vxBase / 680 + 5.2, vzBase / 680 - 3.8, 3) * (isHimalayaMassifs ? 260 : 195) * flankEnv
          : 0;
      const rad = radBase + spurOffset;
      const wy =
        wyBase +
        (flankEnv > 0.001
          ? path.noise.fbm2D(vxBase / 520 - 1.9, vzBase / 520 + 7.4, 2) * (isHimalayaMassifs ? 95 : 70) * flankEnv
          : 0);
      const vIdx = (c * rimRows + r) * 3;
      rimPos[vIdx] = centerX + dirX * rad;
      rimPos[vIdx + 1] = wy;
      rimPos[vIdx + 2] = centerZ + dirZ * rad;
    }
  }
  for (let c = 0; c < rimCols - 1; c++) {
    for (let r = 0; r < rimRows - 1; r++) {
      const a = c * rimRows + r;
      const b = a + 1;
      const d = (c + 1) * rimRows + r;
      const e = d + 1;
      rimIdx.push(a, d, b, b, d, e);
    }
  }
  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute('position', new THREE.BufferAttribute(rimPos, 3));
  rimGeo.setIndex(rimIdx);
  rimGeo.computeVertexNormals();
  rimGeo.computeBoundingBox();
  rimGeo.computeBoundingSphere();
  disposables.push(rimGeo);
  const rimMesh = new THREE.Mesh(rimGeo, mesaMaterial);
  rimMesh.userData.skipFarCascade = true;
  group.add(rimMesh);

  // Low plain out to the rim. Where the view runs past the end of the river valley it lands on hazy ground instead of
  // slipping between the valley & the rim into empty sky.
  const plainGeo = new THREE.CircleGeometry(rimRadius, 40).rotateX(-Math.PI / 2);
  disposables.push(plainGeo);
  const plain = new THREE.Mesh(plainGeo, mesaMaterial);
  plain.position.set(centerX, -8, centerZ);
  // Nearly all of it is hidden, so it's drawn last
  plain.renderOrder = 1;
  plain.userData.skipFarCascade = true;
  group.add(plain);
}
