import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import { CanyonPath } from './CanyonPath';
import type { CanyonTheme } from './CanyonTheme';
import {
  StrataColumn,
  computeStrataCoord,
  createStrataColumn,
} from './StrataProfile';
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
  createFabricWeavePBR,
  createWoodenCratePBR,
} from '../entities/EntityMaterials';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

interface CanyonChunk {
  sStart: number;
  sEnd: number;
  mesh: THREE.Mesh;
}

export interface RiverEnvSample {
  waterDepth: number;
  shadowDeficit: number;
  skyDeficit: number;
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
  sampleTerrainY: (s: number, wx: number, wy: number, wz: number) => number | null;
  sampleRiverEnvironment: (
    s: number,
    signedDistFromCenter: number,
    wx: number,
    riverY: number,
    wz: number
  ) => RiverEnvSample;
  sampleMacroLighting: (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number };
  updateVisibility: (playerS: number) => void;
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
  const strataCol = strataColumn ?? createStrataColumn(effTheme.formations, path.seed);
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
export function assembleCanyonWorldFromPayload(
  payload: CanyonTerrainPayload,
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  effTheme: CanyonTheme,
  strataCol: StrataColumn
): CanyonWorldGeometry {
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
    object: THREE.Object3D;
    shadowCasters: THREE.Object3D[];
    inShadow: boolean;
  }[] = [];

  // Upload 140x240 RGBA16F GPU Macro Shadow-Ceiling & Horizon-Elevation Probe Texture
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

  for (let i = 0; i < payload.chunks.length; i++) {
    const ch = payload.chunks[i];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(ch.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(ch.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(ch.uvs, 2));
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(ch.trailInfos, 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(ch.geoMetas, 3));
    geo.setIndex(new THREE.BufferAttribute(ch.indices, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.userData.skipFarCascade = true;
    group.add(mesh);
    chunks.push({ sStart: ch.sStart, sEnd: ch.sEnd, mesh });
    if (ch.sStart <= path.totalLength + 40) {
      terrainColliders.push({
        sStart: ch.sStart,
        sEnd: ch.sEnd,
        numRows: ch.numRows,
        totalCols: ch.totalCols,
        positions: ch.positions,
      });
    }
  }

  const bridges = buildCanyonBridges(path, rockMaterial, uniforms);
  group.add(bridges.group);

  const solidStructures: SolidStructureColliderData[] = [...bridges.solidObjects];
  const prevStructCount = solidStructures.length;
  const campLanternPositions: THREE.Vector3[] = [];
  buildKickerMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables);
  buildDropLipMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables);
  buildStartAndFinishLandmarks(
    path,
    uniforms,
    effTheme,
    group,
    solidStructures,
    campLanternPositions,
    disposables
  );
  for (let i = prevStructCount; i < solidStructures.length; i++) {
    const st = solidStructures[i];
    const shadowCasters: THREE.Object3D[] = [];
    st.object.traverse((ch) => {
      if (ch.castShadow) shadowCasters.push(ch);
    });
    featureVis.push({
      sStart: st.sStart,
      sEnd: st.sEnd,
      object: st.object,
      shadowCasters,
      inShadow: true,
    });
  }
  buildHorizonMesas(path, mesaMaterial, group, effTheme, strataCol, disposables);

  const probeRaycaster = new THREE.Raycaster();
  const probeOrigin = new THREE.Vector3();
  const probeDown = new THREE.Vector3(0, -1, 0);
  const probeTargets: THREE.Mesh[] = [];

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
    sampleTerrainY(s: number, wx: number, wy: number, wz: number): number | null {
      probeTargets.length = 0;
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        if (ch.sEnd >= s - 22 && ch.sStart <= s + 22) {
          probeTargets.push(ch.mesh);
        }
      }
      if (probeTargets.length === 0) return null;
      probeOrigin.set(wx, wy + 3.5, wz);
      probeRaycaster.set(probeOrigin, probeDown);
      probeRaycaster.near = 0.01;
      probeRaycaster.far = 16.0;
      const hits = probeRaycaster.intersectObjects(probeTargets, false);
      return hits.length > 0 ? hits[0].point.y : null;
    },
    updateVisibility(playerS: number) {
      for (const chunk of chunks) {
        const visible = chunk.sEnd >= playerS - 180 && chunk.sStart <= playerS + 1360;
        chunk.mesh.visible = visible;
        chunk.mesh.castShadow = visible && chunk.sEnd >= playerS - 75 && chunk.sStart <= playerS + 75;
      }
      bridges.updateVisibility(playerS);
      for (let i = 0; i < featureVis.length; i++) {
        const fv = featureVis[i];
        const vis = fv.sEnd >= playerS - 180 && fv.sStart <= playerS + 860;
        fv.object.visible = vis;
        const wantShadow = vis && fv.sEnd >= playerS - 75 && fv.sStart <= playerS + 85;
        if (wantShadow !== fv.inShadow) {
          fv.inShadow = wantShadow;
          for (let j = 0; j < fv.shadowCasters.length; j++) {
            fv.shadowCasters[j].castShadow = wantShadow;
          }
        }
      }
    },
    dispose() {
      for (const c of chunks) c.mesh.geometry.dispose();
      for (const d of disposables) d.dispose();
      bridges.dispose();
      rockMaterial.dispose();
      mesaMaterial.dispose();
    },
  };
}

function buildKickerMeshes(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  disposables: { dispose: () => void }[]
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
      const baseY = ps.ledgeY - 0.45;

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
    indices.push(last + 1, last, last + 3, last, last + 2, last + 3);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aTrailInfo', new THREE.Float32BufferAttribute(trailInfos, 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array((positions.length / 3) * 3), 3));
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
    const lipGeo = new THREE.BoxGeometry(k.halfWidth * 2.02, 0.24, 0.36);
    disposables.push(lipGeo);
    const lipBeam = new THREE.Mesh(lipGeo, timberMat);
    lipBeam.position.set(
      psEnd.trailPos.x + psEnd.right2D.x * k.dCenter,
      lipY - 0.08,
      psEnd.trailPos.z + psEnd.right2D.z * k.dCenter
    );
    lipBeam.rotation.y = Math.atan2(-psEnd.tangent2D.x, -psEnd.tangent2D.z);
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
  disposables: { dispose: () => void }[]
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0xb89c80,
    roughness: 0.9,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'drop-plank');
  disposables.push(timberMat);

  for (const dr of path.drops) {
    const psStart = path.samplePath(dr.sLipStart, dr.branch);
    const psEnd = path.samplePath(dr.sLipEnd, dr.branch);
    const deckWidth = psStart.halfWidth * 1.82;
    const deckLen = dr.sLipEnd - dr.sLipStart + 0.6;

    const midPos = new THREE.Vector3().lerpVectors(psStart.trailPos, psEnd.trailPos, 0.5);
    const yaw = Math.atan2(-psStart.tangent2D.x, -psStart.tangent2D.z);

    const rockGeo = new THREE.BoxGeometry(deckWidth, 0.52, deckLen);
    const count = rockGeo.attributes.position.count;
    const ti = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      ti[i * 2] = 0;
      ti[i * 2 + 1] = 0.65;
    }
    rockGeo.setAttribute('aTrailInfo', new THREE.BufferAttribute(ti, 2));
    rockGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    disposables.push(rockGeo);

    const deck = new THREE.Mesh(rockGeo, rockMaterial);
    deck.position.set(midPos.x, dr.yUpper - 0.22, midPos.z);
    deck.rotation.set(-0.14, yaw, 0, 'YXZ');
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);
    solidStructures.push({ sStart: dr.sLipStart - 4, sEnd: dr.sLipEnd + 4, object: deck });

    const lipTimberGeo = new THREE.BoxGeometry(deckWidth * 0.98, 0.16, 0.34);
    disposables.push(lipTimberGeo);
    const lipTimber = new THREE.Mesh(lipTimberGeo, timberMat);
    lipTimber.position.set(psEnd.trailPos.x, dr.yUpper - 0.36, psEnd.trailPos.z);
    lipTimber.rotation.y = yaw;
    lipTimber.castShadow = true;
    group.add(lipTimber);
    solidStructures.push({ sStart: dr.sLipEnd - 3, sEnd: dr.sLipEnd + 3, object: lipTimber });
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
  disposables.push(
    cratePbr.map,
    cratePbr.bumpMap,
    cratePbr.normalMap,
    cratePbr.roughnessMap,
    awningPbr.map,
    awningPbr.bumpMap,
    awningPbr.normalMap,
    awningPbr.roughnessMap
  );

  const crateMat = new THREE.MeshStandardMaterial({
    map: cratePbr.map,
    normalMap: cratePbr.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: cratePbr.roughnessMap,
    roughness: 0.92,
  });
  applyCanyonAerialHaze(crateMat, uniforms, 'camp-crate');

  const awningMat = new THREE.MeshPhysicalMaterial({
    map: awningPbr.map,
    normalMap: awningPbr.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: awningPbr.roughnessMap,
    roughness: 0.94,
    sheen: 0.65,
    sheenRoughness: 0.72,
    sheenColor: new THREE.Color(0xe6cba4),
    side: THREE.DoubleSide,
  });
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

  placeArch(24, false);
  placeArch(path.totalLength - 42, true);
}

/**
 * Builds geology-coupled, flat-topped stepped desert plateau sandstone buttes, temples & mesas
 * (eliminating smooth cone silhouettes in favor of crisp caprock table-tops and stepped benches).
 */
function buildHorizonMesas(
  path: CanyonPath,
  mesaMaterial: THREE.MeshStandardMaterial,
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
  const mesaRng = new SeededRandom(`${path.seed}-mesas-v2`);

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
    const geo = new THREE.CylinderGeometry(rTop, rBot, height, 36, 26, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;

    const shears = [
      { ax: 1, az: 0.22, cut: 0.78 },
      { ax: -0.92, az: 0.38, cut: 0.74 },
      { ax: 0.18, az: 1.0, cut: 0.76 },
      { ax: -0.26, az: -0.96, cut: 0.79 },
      { ax: 0.76, az: -0.66, cut: 0.81 },
      { ax: -0.72, az: -0.70, cut: 0.77 },
    ];

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const hNorm = (vy + height * 0.5) / height;
      const worldY = vy + height * 0.5 - 10.0;

      const rad = Math.hypot(vx, vz);
      if (rad > 0.01) {
        const horizAngle = Math.atan2(vz, vx);
        const warp = path.noise.noise2D(Math.cos(horizAngle) * 2.4 + seedOffset, hNorm * 3.4);
        const st = computeStrataCoord(worldX + vx, Math.min(590, worldY), worldZ + vz);
        const retreat = strataCol.strataWallProfile(hNorm, warp, st);

        // Hold flat caprock mesa summit (no pointy traffic-cone taper!)
        const targetRad = rBot - retreat * (rBot - rTop);
        const fluting =
          0.90 +
          path.noise.ridgeNoise2D(Math.cos(horizAngle) * 3.6 + seedOffset, Math.sin(horizAngle) * 3.6) *
            0.34;
        const scale = (targetRad * fluting) / rad;
        let nx = vx * scale * elongationX;
        let nz = vz * scale;

        // Sharp planar vertical cliff joints on upper caprock formations
        if (hNorm > 0.34) {
          for (let s = 0; s < shears.length; s++) {
            const sh = shears[s];
            const limit =
              targetRad *
              (s % 2 === 0 ? elongationX : 1.0) *
              (sh.cut * 0.92 + hash11(seedOffset + s * 3.1) * 0.14);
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
        pos.setX(i, rx);
        pos.setZ(i, rz);
      } else {
        // Subtle table-top caprock relief on flat mesa summit
        pos.setY(i, vy + (hash11(seedOffset) - 0.5) * 2.5);
      }
    }

    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    disposables.push(geo);
    const m = new THREE.Mesh(geo, mesaMaterial);
    return m;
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

    const flankCount = mesaRng.int(3, 4);
    const startSide = mesaRng.chance(0.5) ? -1 : 1;
    for (let i = 0; i < flankCount; i++) {
      const sPos = 540 + (i + 0.5) * (1580 / flankCount) + mesaRng.range(-130, 130);
      const side = (i % 2 === 0 ? startSide : -startSide);
      const rc = path.samplePath(Math.max(200, Math.min(path.totalLength - 80, sPos)), 'main').riverCenter;
      const dims = pickStyleDims(false);
      rawButteSpecs.push({
        wx: rc.x + side * mesaRng.range(980, 1260),
        wz: rc.z + mesaRng.range(-120, 120),
        ...dims,
        yaw: mesaRng.range(-Math.PI, Math.PI),
      });
    }

    const farCount = mesaRng.int(2, 3);
    for (let i = 0; i < farCount; i++) {
      const dims = pickStyleDims(true);
      const xSpread = farCount === 2 ? (i === 0 ? -560 : 580) : (i - 1) * 640;
      rawButteSpecs.push({
        wx: anchorX + xSpread + mesaRng.range(-240, 240),
        wz: anchorZ - (760 + i * 520 + mesaRng.range(0, 260)),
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
    const sMaxClear = path.totalLength + path.downstreamLength;
    for (let iter = 0; iter < 5; iter++) {
      let worstDist = Infinity;
      let nearX = 0;
      let nearZ = 0;
      for (let s = 0; s <= sMaxClear; s += 30) {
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
    const clusterMaxR = spec.baseR * Math.max(spec.elong, 1.35) * 1.35 + spec.baseR * 0.65;
    const [wx, wz] = enforceCorridorClearance(spec.wx, spec.wz, clusterMaxR);
    const cluster = new THREE.Group();
    cluster.position.set(wx, -10, wz);

    const main = createSteppedButte(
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

    // Stepped flanking temple shoulders & lower Redwall benches
    for (let k = 0; k < 2; k++) {
      const ang = spec.yaw + k * Math.PI + 0.45;
      const subH = spec.h * (0.52 + k * 0.16);
      const offX = Math.cos(ang) * spec.baseR * 0.58;
      const offZ = Math.sin(ang) * spec.baseR * 0.58;
      const sub = createSteppedButte(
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

  // Stepped multi-tier far horizon plateau escarpment
  const rimCols = 80;
  const rimRows = 5;
  const rimSpan = 7400;
  const rimPos = new Float32Array(rimCols * rimRows * 3);
  const rimIdx: number[] = [];
  for (let c = 0; c < rimCols; c++) {
    const frac = c / (rimCols - 1);
    const rx = anchorX + (frac - 0.5) * rimSpan;
    const baseZ = anchorZ - 4700 + Math.sin(frac * Math.PI * 3.0) * 340;
    const crestH =
      595 +
      theme.rimHeightOffset * 0.85 +
      path.noise.ridgeNoise2D(frac * 8.5, 1.4) * 85 +
      path.noise.fbm2D(frac * 16.0, 4.2, 3) * 45;

    for (let r = 0; r < rimRows; r++) {
      const u = r / (rimRows - 1);
      const wy = -28 + u * (crestH + 28);
      const st = computeStrataCoord(rx, Math.min(590, Math.max(0, wy)), baseZ);
      const retreat = strataCol.strataWallProfile(u, 0, st);
      const rz = baseZ + (1.0 - retreat) * 420;
      const vIdx = (c * rimRows + r) * 3;
      rimPos[vIdx] = rx;
      rimPos[vIdx + 1] = wy;
      rimPos[vIdx + 2] = rz;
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
}
