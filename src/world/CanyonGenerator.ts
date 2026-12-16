import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import { canyonCliffAndTalusProfile, strataWallProfile } from './StrataProfile';
import { CanyonShaderUniforms, applyCanyonAerialHaze, createCanyonRockMaterial } from '../shaders/CanyonRockMaterial';

interface CanyonChunk {
  sStart: number;
  sEnd: number;
  mesh: THREE.Mesh;
}

export interface CanyonWorldGeometry {
  group: THREE.Group;
  chunks: CanyonChunk[];
  rockMaterial: THREE.MeshStandardMaterial;
  mesaMaterial: THREE.MeshStandardMaterial;
  updateVisibility: (playerS: number) => void;
  dispose: () => void;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash11(p: number): number {
  const s = Math.sin(p * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Computes real 3D geometric overhang & blocky slab protrusion for the hero close-up cliff face
 * immediately to the left of the sandy riding trail.
 */
function heroCliffSlabDisplacement(s: number, heightAboveTrail: number, path: CanyonPath): {
  protrusion: number;
  yJitter: number;
} {
  // Fade out over lowest 1.15m so cliff toe blends cleanly into trail sand without blocking rider path
  const toeFade = smoothstep(0.0, 1.25, heightAboveTrail);
  if (toeFade <= 0.001) return { protrusion: 0, yJitter: 0 };

  const bedWarp = path.noise.fbm2D(s * 0.018, heightAboveTrail * 0.035, 2) * 3.4;
  const hBed = heightAboveTrail + bedWarp;
  const bedIndex = Math.floor(hBed / 3.1);
  const bedPhase = fract(hBed / 3.1);

  // Bold overhanging upper rock slab (0.18..0.90) vs sharply recessed horizontal bedding seam (<0.18)
  const slabShelf =
    smoothstep(0.06, 0.22, bedPhase) * (1.0 - smoothstep(0.86, 0.99, bedPhase) * 0.42);
  const undercut = (1.0 - smoothstep(0.0, 0.18, bedPhase)) * -1.35;

  // Wide terraced sandstone block segments (8-16m wide) separated by angular joints
  const blockFreq = 0.095 + (bedIndex % 3) * 0.032;
  const bs = s * blockFreq + bedIndex * 4.37;
  const bIdx = Math.floor(bs);
  const bFrac = fract(bs);
  const jointNotch = smoothstep(0.0, 0.12, bFrac) * smoothstep(1.0, 0.88, bFrac);
  const blockTone = hash11(bIdx + bedIndex * 19.1);
  const blockProtrude = 1.05 + blockTone * 1.95;

  // Larger rocky headland spurs jutting out along the cliff
  const buttress =
    Math.pow(path.noise.ridgeNoise2D(s * 0.032, bedIndex * 0.6), 1.45) * 2.45;

  const rawProtrusion = (slabShelf * blockProtrude * jointNotch + undercut + buttress * 0.55) * toeFade;
  const yJitter = (blockTone - 0.5) * 0.55 * toeFade;
  return { protrusion: rawProtrusion, yJitter };
}

export function buildCanyonWorld(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms
): CanyonWorldGeometry {
  const group = new THREE.Group();
  const rockMaterial = createCanyonRockMaterial(uniforms, { hasTrailInfo: true, keySuffix: 'canyon-trail' });
  const mesaMaterial = createCanyonRockMaterial(uniforms, { hasTrailInfo: false, keySuffix: 'canyon-mesa' });

  const chunks: CanyonChunk[] = [];
  const totalGenStart = -56;
  const totalGenEnd = path.totalLength + 112;
  const chunkCount = 16;
  const chunkSpan = (totalGenEnd - totalGenStart) / chunkCount;
  const sStep = 2.1;

  // 68-column canyon cross-section: rich 22-col far canyon wall for side-canyons & talus cones
  const leftPlateauCols = 4;
  const leftUpperCols = 9;
  const heroCliffCols = 13;
  const trailCols = 6;
  const outerDropTalusCols = 12;
  const riverCols = 2;
  const rightWallCols = 22;
  const totalCols =
    leftPlateauCols +
    leftUpperCols +
    heroCliffCols +
    trailCols +
    outerDropTalusCols +
    riverCols +
    rightWallCols; // 68

  const samplePathClamped = (s: number) => {
    if (s >= 0 && s <= path.totalLength) return path.samplePath(s);
    const clamped = s < 0 ? 0 : path.totalLength;
    const base = path.samplePath(clamped);
    const ds = s - clamped;
    const pos = base.trailPos.clone().addScaledVector(base.tangent2D, ds);
    const river = base.riverCenter.clone().addScaledVector(base.tangent2D, ds);
    return {
      ...base,
      s,
      trailPos: pos,
      riverCenter: river,
      ledgeY: s < 0 ? base.ledgeY : Math.max(8.5, base.ledgeY - ds * 0.02),
      riverY: s < 0 ? base.riverY : Math.max(5.5, base.riverY - ds * 0.005),
    };
  };

  interface PendingChunkData {
    sStart: number;
    sEnd: number;
    numRows: number;
    positions: Float32Array;
    trailInfos: Float32Array;
    geoMetas: Float32Array;
    uvs: Float32Array;
    indices: number[];
  }
  const pendingChunks: PendingChunkData[] = [];

  for (let ci = 0; ci < chunkCount; ci++) {
    const sStart = totalGenStart + ci * chunkSpan;
    const sEnd = sStart + chunkSpan;
    const numRows = Math.max(2, Math.ceil((sEnd - sStart) / sStep) + 1);
    const actualStep = (sEnd - sStart) / (numRows - 1);

    const positions = new Float32Array(numRows * totalCols * 3);
    const trailInfos = new Float32Array(numRows * totalCols * 2);
    const geoMetas = new Float32Array(numRows * totalCols * 3);
    const uvs = new Float32Array(numRows * totalCols * 2);
    const indices: number[] = [];

    for (let r = 0; r < numRows; r++) {
      const s = sStart + r * actualStep;
      const ps = samplePathClamped(s);

      // Broad Colorado Plateau rim height (flattens naturally into wide desert tablelands)
      const leftRimY = 588 + path.noise.noise2D(s * 0.0035, 1.7) * 24;
      const rightRimY = 582 + path.noise.noise2D(s * 0.0032, 44.2) * 32;

      const trailInnerX = ps.trailPos.x - ps.right2D.x * (ps.halfWidth + 0.85);
      const trailInnerZ = ps.trailPos.z - ps.right2D.z * (ps.halfWidth + 0.85);
      const trailOuterX = ps.trailPos.x + ps.right2D.x * (ps.halfWidth + 0.65);
      const trailOuterZ = ps.trailPos.z + ps.right2D.z * (ps.halfWidth + 0.65);

      const riverLeftX = ps.riverCenter.x - ps.riverRight2D.x * ps.riverHalfWidth;
      const riverLeftZ = ps.riverCenter.z - ps.riverRight2D.z * ps.riverHalfWidth;
      const riverRightX = ps.riverCenter.x + ps.riverRight2D.x * ps.riverHalfWidth;
      const riverRightZ = ps.riverCenter.z + ps.riverRight2D.z * ps.riverHalfWidth;

      // Sandy river point bars flanking the river channel
      const leftBarWidth = 10.0 + Math.max(0, path.noise.noise2D(s * 0.012, 8.2)) * 12.0;
      const rightBarWidth = 11.0 + Math.max(0, path.noise.noise2D(s * 0.011, 29.5)) * 15.0;
      const leftBarEdgeX = riverLeftX - ps.riverRight2D.x * leftBarWidth;
      const leftBarEdgeZ = riverLeftZ - ps.riverRight2D.z * leftBarWidth;
      const rightBarEdgeX = riverRightX + ps.riverRight2D.x * rightBarWidth;
      const rightBarEdgeZ = riverRightZ + ps.riverRight2D.z * rightBarWidth;

      // Left canyon crenellated buttresses & tributary coves
      const leftFluting =
        Math.pow(path.noise.ridgeNoise2D(s * 0.028, 3.1), 1.55) * 16.0 +
        Math.pow(path.noise.ridgeNoise2D(s * 0.006, 9.8), 1.3) * 46.0;

      // Far canyon tributary side-canyon drainages & variable talus cone height
      const sideDrainage = Math.max(0, path.noise.fbm2D(s * 0.0034, 17.3, 3) + 0.08);
      const sideCanyonCut = Math.pow(sideDrainage, 1.45) * 240.0;
      const talusTopLocal = Math.max(
        0.34,
        Math.min(0.64, 0.42 + Math.min(0.22, sideDrainage * 0.30) + path.noise.noise2D(s * 0.014, 5.5) * 0.07)
      );

      // Hero close-up cliff zone spans 26m above trail (or up to rim when near start overlook)
      const totalLeftWallH = Math.max(26, leftRimY - ps.ledgeY);
      const heroTopH = Math.min(totalLeftWallH * 0.85, 26.0);
      const heroBaseRetreat = 9.5;

      const upperSpan = Math.max(28, (totalLeftWallH - heroTopH) * 0.34 + leftFluting);
      const plateauDistances = [380, 185, 72, 16];

      let col = 0;

      // --- 1. LEFT DESERT PLATEAU RIM ---
      for (let i = 0; i < leftPlateauCols; i++) {
        const distOut = heroBaseRetreat + upperSpan + plateauDistances[i];
        const tableRelief =
          path.noise.fbm2D((trailInnerX - ps.right2D.x * distOut) * 0.006, (trailInnerZ - ps.right2D.z * distOut) * 0.006, 3) *
          18.0;
        const wx = trailInnerX - ps.right2D.x * distOut;
        const wz = trailInnerZ - ps.right2D.z * distOut;
        const wy = leftRimY + tableRelief * (1.0 - i / leftPlateauCols);

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = -1.2;
        trailInfos[idx * 2 + 1] = 0.0;
        geoMetas[idx * 3] = 0.0;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 2. UPPER LEFT CRENELLATED CAPROCK CLIFF & TALUS ---
      for (let i = 0; i < leftUpperCols; i++) {
        const u = 1.0 - i / leftUpperCols;
        const stepped = canyonCliffAndTalusProfile(u, path.noise.noise2D(s * 0.018, u * 3.5));
        const buttress =
          Math.pow(path.noise.ridgeNoise2D(s * 0.036, u * 1.4 + 2.2), 1.4) * 14.0 * Math.sin(u * Math.PI);
        const distFromToe = heroBaseRetreat + stepped * upperSpan + buttress;

        const wx = trailInnerX - ps.right2D.x * distFromToe;
        const wz = trailInnerZ - ps.right2D.z * distFromToe;
        const wy = ps.ledgeY + heroTopH + u * (totalLeftWallH - heroTopH);

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = -1.2;
        trailInfos[idx * 2 + 1] = 0.0;
        geoMetas[idx * 3] = u < 0.42 ? (1.0 - smoothstep(0.28, 0.44, u)) * 0.55 : 0.0;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 3. HERO 3D-DISPLACED TRAILSIDE SANDSTONE CLIFF (0..26m above trail!) ---
      for (let i = 0; i < heroCliffCols; i++) {
        const u = 1.0 - i / heroCliffCols;
        const hAbove = u * heroTopH;
        const baseStep = Math.pow(u, 1.15) * heroBaseRetreat;
        const slab = heroCliffSlabDisplacement(s, hAbove, path);

        const safeProtrude = Math.min(baseStep * 0.82, Math.max(-2.2, slab.protrusion));
        const distLeft = Math.max(0.15, baseStep - safeProtrude);

        const wx = trailInnerX - ps.right2D.x * distLeft;
        const wz = trailInnerZ - ps.right2D.z * distLeft;
        const wy = ps.ledgeY + hAbove + slab.yJitter;

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = -1.1;
        trailInfos[idx * 2 + 1] = hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0;
        geoMetas[idx * 3] = 0.0;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 4. WIND-RIPPLED SANDY TRAIL LEDGE ---
      for (let i = 0; i < trailCols; i++) {
        const frac = i / (trailCols - 1);
        const latNorm = frac * 2.0 - 1.0;
        const d = latNorm * (ps.halfWidth + (latNorm < 0 ? 0.85 : 0.65));

        const innerBerm = latNorm < -0.78 ? Math.pow((-latNorm - 0.78) / 0.22, 1.6) * 0.42 : 0.0;
        const edgeJitter =
          Math.abs(latNorm) > 0.72
            ? path.noise.noise2D(s * 0.28, d * 0.5) * 0.08
            : path.noise.noise2D(s * 0.35, d * 0.4) * 0.03;
        const wy = ps.ledgeY + innerBerm + edgeJitter;

        const idx = r * totalCols + col;
        positions[idx * 3] = ps.trailPos.x + ps.right2D.x * d;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = ps.trailPos.z + ps.right2D.z * d;
        trailInfos[idx * 2] = latNorm;
        trailInfos[idx * 2 + 1] = 1.0;
        geoMetas[idx * 3] = 0.0;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 5. OUTER CRENELLATED CLIFF DROP + GULLIED CONICAL TALUS APRON + LEFT RIVER BAR ---
      const outerDropHeight = Math.max(0.5, ps.ledgeY - (ps.riverY + 0.3));
      const dropDist = Math.hypot(leftBarEdgeX - trailOuterX, leftBarEdgeZ - trailOuterZ);
      for (let i = 0; i < outerDropTalusCols; i++) {
        let wx: number;
        let wz: number;
        let wy: number;
        let sandMask = 0.0;
        let talusVal = 0.0;

        if (i >= outerDropTalusCols - 2) {
          const barU = i === outerDropTalusCols - 2 ? 0.5 : 1.0;
          wx = leftBarEdgeX + (riverLeftX - leftBarEdgeX) * barU;
          wz = leftBarEdgeZ + (riverLeftZ - leftBarEdgeZ) * barU;
          wy = ps.riverY + (1.0 - barU) * 0.45 - (barU === 1.0 ? 0.4 : 0.0);
          sandMask = 0.85;
          talusVal = 0.4;
        } else {
          const wallFrac = (i + 1) / (outerDropTalusCols - 2);
          const hNorm = 1.0 - wallFrac;
          const profile = canyonCliffAndTalusProfile(hNorm, path.noise.noise2D(s * 0.02, hNorm * 3.0 + 7.0));
          const horizProg = 1.0 - profile;

          const gullyRib =
            path.noise.ridgeNoise2D(s * 0.048, wallFrac * 2.2 + 5.1) *
            Math.min(7.5, dropDist * 0.14) *
            Math.sin(wallFrac * Math.PI);

          wx = trailOuterX + (leftBarEdgeX - trailOuterX) * horizProg + ps.riverRight2D.x * gullyRib;
          wz = trailOuterZ + (leftBarEdgeZ - trailOuterZ) * horizProg + ps.riverRight2D.z * gullyRib;
          wy = ps.riverY + 0.45 + hNorm * outerDropHeight;
          sandMask = hNorm < 0.15 ? (1.0 - hNorm / 0.15) * 0.5 : 0.0;
          talusVal = (1.0 - smoothstep(0.36, 0.52, hNorm)) * (ps.ledgeY > 120 ? 0.85 : 0.35);
        }

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = 1.2;
        trailInfos[idx * 2 + 1] = sandMask;
        geoMetas[idx * 3] = talusVal;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 6. RIVER CHANNEL BED ---
      for (let i = 0; i < riverCols; i++) {
        const frac = i / (riverCols - 1);
        const wx = riverLeftX + (riverRightX - riverLeftX) * frac;
        const wz = riverLeftZ + (riverRightZ - riverLeftZ) * frac;
        const wy = ps.riverY - 2.4 - Math.sin(frac * Math.PI) * 1.4;

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = 0.0;
        trailInfos[idx * 2 + 1] = 0.0;
        geoMetas[idx * 3] = 0.0;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }

      // --- 7. OPPOSITE (FAR) WALL: SANDY BAR -> FANNING TALUS CONES -> SIDE-CANYON CAPROCK AMPHITHEATERS -> PLATEAU ---
      const rightWallHeight = rightRimY - (ps.riverY + 0.4);
      const rightSlopeSpan = 265.0;
      const rightPlateauOffsets = [24, 140, 360];

      for (let i = 0; i < rightWallCols; i++) {
        let wx: number;
        let wz: number;
        let wy: number;
        let sandMask = 0.0;
        let talusVal = 0.0;

        if (i < 2) {
          // Flat ochre sandy river point bar
          const barU = (i + 1) / 2;
          wx = riverRightX + (rightBarEdgeX - riverRightX) * barU;
          wz = riverRightZ + (rightBarEdgeZ - riverRightZ) * barU;
          wy = ps.riverY + barU * 0.45;
          sandMask = 0.85;
          talusVal = 0.35;
        } else if (i < rightWallCols - rightPlateauOffsets.length) {
          const slopeIdx = i - 2;
          const slopeCount = rightWallCols - 2 - rightPlateauOffsets.length; // 17 slope rings
          const u = (slopeIdx + 1) / slopeCount; // 0 -> 1 up to rim

          const profile = canyonCliffAndTalusProfile(
            u,
            path.noise.noise2D(s * 0.010, u * 3.2 + 21.0),
            talusTopLocal
          );

          // Upper bedrock recesses into deep V-cut tributary side-canyons / box amphitheaters
          const alcoveRecess = sideCanyonCut * smoothstep(0.20, 0.85, u);

          // Tier-independent headland spurs (different noise offsets per geological tier so nothing lines up vertically!)
          const tierPhase = Math.floor(u * 4.0);
          const tierSpurs =
            path.noise.fbm2D(s * 0.011 + tierPhase * 11.3, u * 3.2 + 7.1, 2) *
            34.0 *
            smoothstep(0.16, 0.85, u);

          // Lower conical talus fans flare OUT toward the river below side-canyon chutes
          const talusEnv = Math.sin(Math.min(1.0, u / Math.max(0.15, talusTopLocal)) * Math.PI);
          const fanCone =
            u <= talusTopLocal + 0.06
              ? talusEnv * Math.min(44.0, sideCanyonCut * 0.28)
              : 0.0;
          const screeLobes =
            path.noise.fbm2D(s * 0.022, u * 2.5 + 13.0, 2) *
            14.0 *
            (1.0 - smoothstep(0.32, 0.68, u));

          // Occasional bedrock spur poking cleanly through the talus apron
          const protrudingRib = path.noise.ridgeNoise2D(s * 0.015 + 3.4, u * 1.4) > 0.78 ? 1 : 0;

          const distOut = Math.max(
            4.0,
            profile * rightSlopeSpan + alcoveRecess + tierSpurs - fanCone + screeLobes
          );

          wx = rightBarEdgeX + ps.riverRight2D.x * distOut;
          wz = rightBarEdgeZ + ps.riverRight2D.z * distOut;
          wy = ps.riverY + 0.45 + u * rightWallHeight;

          // Smooth talus mask: 1.0 on sweeping scree cones (buries horizontal strata!), 0.0 on upper bedrock cliffs
          const baseTalus = 1.0 - smoothstep(talusTopLocal - 0.05, talusTopLocal + 0.04, u);
          talusVal = protrudingRib ? baseTalus * 0.30 : baseTalus;
        } else {
          // Broad desert plateau rim extending far outward behind side-canyon amphitheaters
          const pIdx = i - (rightWallCols - rightPlateauOffsets.length);
          const distOut = rightSlopeSpan + sideCanyonCut * 0.92 + rightPlateauOffsets[pIdx];
          wx = rightBarEdgeX + ps.riverRight2D.x * distOut;
          wz = rightBarEdgeZ + ps.riverRight2D.z * distOut;
          const plateauUndul = path.noise.fbm2D(wx * 0.005, wz * 0.005, 3) * 16.0;
          wy = rightRimY + plateauUndul;
          talusVal = 0.0;
        }

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = 0.0;
        trailInfos[idx * 2 + 1] = sandMask;
        geoMetas[idx * 3] = talusVal;
        uvs[idx * 2] = col / totalCols;
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      }
    }

    for (let r = 0; r < numRows - 1; r++) {
      for (let c = 0; c < totalCols - 1; c++) {
        const a = r * totalCols + c;
        const b = a + 1;
        const d = (r + 1) * totalCols + c;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }

    pendingChunks.push({ sStart, sEnd, numRows, positions, trailInfos, geoMetas, uvs, indices });
  }

  // Bake kilometer-scale directional sun shadows & alcove ambient occlusion across all canyon walls
  bakeMacroCanyonShadows(pendingChunks, uniforms.uSunDir.value);

  for (const pc of pendingChunks) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pc.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(pc.uvs, 2));
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(pc.trailInfos, 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(pc.geoMetas, 3));
    geo.setIndex(pc.indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
    chunks.push({ sStart: pc.sStart, sEnd: pc.sEnd, mesh });
  }

  buildKickerMeshes(path, rockMaterial, uniforms, group);
  buildDropLipMeshes(path, rockMaterial, uniforms, group);
  buildStartAndFinishLandmarks(path, uniforms, group);
  buildHorizonMesas(path, mesaMaterial, group);

  return {
    group,
    chunks,
    rockMaterial,
    mesaMaterial,
    updateVisibility(playerS: number) {
      for (const chunk of chunks) {
        const visible = chunk.sEnd >= playerS - 180 && chunk.sStart <= playerS + 1250;
        chunk.mesh.visible = visible;
        chunk.mesh.castShadow = visible && chunk.sEnd >= playerS - 75 && chunk.sStart <= playerS + 75;
      }
    },
    dispose() {
      for (const c of chunks) c.mesh.geometry.dispose();
      rockMaterial.dispose();
      mesaMaterial.dispose();
    },
  };
}

function buildKickerMeshes(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    color: 0x5c3c24,
    roughness: 0.9,
    metalness: 0.04,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'kicker-timber');

  for (const k of path.kickers) {
    const segs = 12;
    const positions: number[] = [];
    const trailInfos: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const s = k.sStart + u * k.length;
      const ps = path.samplePath(s);
      const rampY = ps.ledgeY + k.height * Math.pow(u, 1.68);
      const baseY = ps.ledgeY - 0.4;

      const leftD = k.dCenter - k.halfWidth;
      const rightD = k.dCenter + k.halfWidth;
      const pL = new THREE.Vector3(ps.trailPos.x + ps.right2D.x * leftD, rampY, ps.trailPos.z + ps.right2D.z * leftD);
      const pR = new THREE.Vector3(ps.trailPos.x + ps.right2D.x * rightD, rampY, ps.trailPos.z + ps.right2D.z * rightD);
      const bL = new THREE.Vector3(pL.x, baseY, pL.z);
      const bR = new THREE.Vector3(pR.x, baseY, pR.z);

      positions.push(pL.x, pL.y, pL.z, pR.x, pR.y, pR.z, bL.x, bL.y, bL.z, bR.x, bR.y, bR.z);
      // Top of ramp blends natural sand & sandstone; sides look like fractured rock wedges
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

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    // Weathered timber lip beam framing the natural sandstone kicker edge
    const psEnd = path.samplePath(k.sEnd);
    const lipY = psEnd.ledgeY + k.height;
    const lipBeam = new THREE.Mesh(new THREE.BoxGeometry(k.halfWidth * 2.02, 0.24, 0.36), timberMat);
    lipBeam.position.set(
      psEnd.trailPos.x + psEnd.right2D.x * k.dCenter,
      lipY - 0.08,
      psEnd.trailPos.z + psEnd.right2D.z * k.dCenter
    );
    lipBeam.rotation.y = Math.atan2(-psEnd.tangent2D.x, -psEnd.tangent2D.z);
    lipBeam.castShadow = true;
    lipBeam.receiveShadow = true;
    group.add(lipBeam);
  }
}

function bakeMacroCanyonShadows(
  chunks: { positions: Float32Array; geoMetas: Float32Array }[],
  sunDir: THREE.Vector3
): void {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const ch of chunks) {
    const pos = ch.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i];
      const z = pos[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  const gw = 320;
  const gh = 560;
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const invSpanX = (gw - 1) / spanX;
  const invSpanZ = (gh - 1) / spanZ;

  const dem = new Float32Array(gw * gh);
  dem.fill(-9999);

  for (const ch of chunks) {
    const pos = ch.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const gx = Math.max(0, Math.min(gw - 1, Math.round((pos[i] - minX) * invSpanX)));
      const gz = Math.max(0, Math.min(gh - 1, Math.round((pos[i + 2] - minZ) * invSpanZ)));
      const cell = gz * gw + gx;
      if (pos[i + 1] > dem[cell]) dem[cell] = pos[i + 1];
    }
  }

  // Two max-dilation passes bridge wide plateau cells without holes
  const temp = new Float32Array(gw * gh);
  for (let pass = 0; pass < 2; pass++) {
    for (let z = 0; z < gh; z++) {
      const z0 = Math.max(0, z - 1);
      const z1 = Math.min(gh - 1, z + 1);
      for (let x = 0; x < gw; x++) {
        const x0 = Math.max(0, x - 1);
        const x1 = Math.min(gw - 1, x + 1);
        let m = dem[z * gw + x];
        for (let nz = z0; nz <= z1; nz++) {
          const row = nz * gw;
          for (let nx = x0; nx <= x1; nx++) {
            const v = dem[row + nx];
            if (v > m) m = v;
          }
        }
        temp[z * gw + x] = m;
      }
    }
    dem.set(temp);
  }

  const sampleDem = (wx: number, wz: number): number => {
    const fx = (wx - minX) * invSpanX;
    const fz = (wz - minZ) * invSpanZ;
    if (fx < 0 || fx >= gw - 1 || fz < 0 || fz >= gh - 1) return -9999;
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = dem[z0 * gw + x0];
    const i10 = dem[z0 * gw + x0 + 1];
    const i01 = dem[(z0 + 1) * gw + x0];
    const i11 = dem[(z0 + 1) * gw + x0 + 1];
    const a = i00 + (i10 - i00) * tx;
    const b = i01 + (i11 - i01) * tx;
    return a + (b - a) * tz;
  };

  const marchDists = [18, 38, 68, 110, 165, 240, 340];
  const sx = sunDir.x;
  const sy = sunDir.y;
  const sz = sunDir.z;

  for (const ch of chunks) {
    const pos = ch.positions;
    const meta = ch.geoMetas;
    const vertCount = pos.length / 3;
    for (let v = 0; v < vertCount; v++) {
      const wx = pos[v * 3];
      const wy = pos[v * 3 + 1];
      const wz = pos[v * 3 + 2];

      let shadowDeficit = 0.0;
      for (let m = 0; m < marchDists.length; m++) {
        const t = marchDists[m];
        const demY = sampleDem(wx + sx * t, wz + sz * t);
        if (demY > -900) {
          const rayY = wy + sy * t;
          const occ = (demY - rayY - 2.0) / (6.0 + t * 0.06);
          if (occ > shadowDeficit) {
            shadowDeficit = occ > 0.84 ? 0.84 : occ;
          }
        }
      }

      // 4-neighbor alcove occlusion at 50m radius
      let sumN = 0;
      let validN = 0;
      const nOff = 50;
      const nHeights = [
        sampleDem(wx + nOff, wz),
        sampleDem(wx - nOff, wz),
        sampleDem(wx, wz + nOff),
        sampleDem(wx, wz - nOff),
      ];
      for (let k = 0; k < 4; k++) {
        if (nHeights[k] > -900) {
          sumN += nHeights[k];
          validN++;
        }
      }
      let alcoveDeficit = 0.0;
      if (validN > 0) {
        const avgN = sumN / validN;
        if (avgN > wy) {
          alcoveDeficit = Math.min(0.50, (avgN - wy) / 75.0);
        }
      }

      meta[v * 3 + 1] = shadowDeficit;
      meta[v * 3 + 2] = alcoveDeficit;
    }
  }
}

function buildDropLipMeshes(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    color: 0x5c3c24,
    roughness: 0.9,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'drop-plank');

  for (const dr of path.drops) {
    const psStart = path.samplePath(dr.sLipStart);
    const psEnd = path.samplePath(dr.sLipEnd);
    const deckWidth = psStart.halfWidth * 1.82;
    const deckLen = dr.sLipEnd - dr.sLipStart + 0.6;

    const midPos = new THREE.Vector3().lerpVectors(psStart.trailPos, psEnd.trailPos, 0.5);
    const yaw = Math.atan2(-psStart.tangent2D.x, -psStart.tangent2D.z);

    // Projecting caprock shelf slab with weathered timber edge beams
    const rockGeo = new THREE.BoxGeometry(deckWidth, 0.52, deckLen);
    const count = rockGeo.attributes.position.count;
    const ti = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      ti[i * 2] = 0;
      ti[i * 2 + 1] = 0.65;
    }
    rockGeo.setAttribute('aTrailInfo', new THREE.BufferAttribute(ti, 2));
    rockGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array(count * 3), 3));

    const deck = new THREE.Mesh(rockGeo, rockMaterial);
    deck.position.set(midPos.x, dr.yUpper - 0.22, midPos.z);
    deck.rotation.set(-0.14, yaw, 0, 'YXZ');
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);

    const lipTimber = new THREE.Mesh(new THREE.BoxGeometry(deckWidth * 0.98, 0.16, 0.34), timberMat);
    lipTimber.position.set(psEnd.trailPos.x, dr.yUpper - 0.36, psEnd.trailPos.z);
    lipTimber.rotation.y = yaw;
    lipTimber.castShadow = true;
    group.add(lipTimber);
  }
}

function buildStartAndFinishLandmarks(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  group: THREE.Group
): void {
  const timberMat = new THREE.MeshStandardMaterial({ color: 0x4f301b, roughness: 0.88 });
  applyCanyonAerialHaze(timberMat, uniforms, 'arch-timber');
  const bannerMat = new THREE.MeshStandardMaterial({
    color: 0xb84620,
    roughness: 0.78,
  });
  applyCanyonAerialHaze(bannerMat, uniforms, 'arch-banner');
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xd9a03b,
    roughness: 0.6,
  });
  applyCanyonAerialHaze(goldMat, uniforms, 'arch-gold');

  const placeArch = (s: number, isFinish: boolean) => {
    const ps = path.samplePath(s);
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const span = isFinish ? 14.0 : 9.4;
    const archGroup = new THREE.Group();
    archGroup.position.set(ps.trailPos.x, ps.ledgeY, ps.trailPos.z);
    archGroup.rotation.y = yaw;

    const postGeo = new THREE.CylinderGeometry(0.24, 0.32, 6.2, 8);
    const postL = new THREE.Mesh(postGeo, timberMat);
    postL.position.set(-span * 0.5, 3.0, 0);
    postL.castShadow = true;
    const postR = new THREE.Mesh(postGeo, timberMat);
    postR.position.set(span * 0.5, 3.0, 0);
    postR.castShadow = true;

    const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(span + 1.4, 0.45, 0.45), timberMat);
    crossBeam.position.set(0, 5.8, 0);
    crossBeam.castShadow = true;

    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(span * 0.84, 1.05, 0.16),
      isFinish ? goldMat : bannerMat
    );
    banner.position.set(0, 5.0, 0);

    archGroup.add(postL, postR, crossBeam, banner);
    group.add(archGroup);
  };

  placeArch(24, false);
  placeArch(path.totalLength - 42, true);
}

/**
 * Builds craggy multi-pillar sandstone castle spires & distant canyon mountain rim
 * matching the monumental background silhouettes in both reference photos.
 */
function buildHorizonMesas(
  path: CanyonPath,
  mesaMaterial: THREE.MeshStandardMaterial,
  group: THREE.Group
): void {
  const endSample = path.samplePath(path.totalLength);
  const startSample = path.samplePath(0);
  const anchorX = (startSample.riverCenter.x + endSample.riverCenter.x) * 0.5;
  const anchorZ = endSample.riverCenter.z;

  const createCraggyPillar = (
    rTop: number,
    rBot: number,
    height: number,
    seedOffset: number
  ): THREE.Mesh => {
    const geo = new THREE.CylinderGeometry(rTop, rBot, height, 24, 14, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;

    // 6 angular planar shear directions so towers look fractured & faceted rather than round
    const shears = [
      { ax: 1, az: 0.25, cut: 0.76 },
      { ax: -0.9, az: 0.42, cut: 0.72 },
      { ax: 0.2, az: 1.0, cut: 0.74 },
      { ax: -0.3, az: -0.95, cut: 0.78 },
      { ax: 0.75, az: -0.68, cut: 0.81 },
      { ax: -0.7, az: -0.72, cut: 0.79 },
    ];

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const hNorm = (vy + height * 0.5) / height;

      const rad = Math.hypot(vx, vz);
      if (rad > 0.01) {
        const horizAngle = Math.atan2(vz, vx);
        const warp = path.noise.noise2D(Math.cos(horizAngle) * 2.2 + seedOffset, hNorm * 3.8);
        const retreat = strataWallProfile(hNorm, warp);
        // Taper upper 30% slightly into craggy desert castle pinnacles
        const summitTaper = hNorm > 0.68 ? 1.0 - ((hNorm - 0.68) / 0.32) * 0.42 : 1.0;
        const targetRad = (rBot - retreat * (rBot - rTop)) * summitTaper;
        const crag = 0.88 + path.noise.ridgeNoise2D(vx * 0.0085 + seedOffset, vz * 0.0085) * 0.58;
        const scale = (targetRad * crag) / rad;
        let nx = vx * scale;
        let nz = vz * scale;

        // Planar facet cuts on upper spire tower
        if (hNorm > 0.28) {
          for (let s = 0; s < shears.length; s++) {
            const sh = shears[s];
            const limit = targetRad * (sh.cut * 0.92 + hash11(seedOffset + s * 3.1) * 0.14);
            const dot = (nx * sh.ax + nz * sh.az) / Math.hypot(sh.ax, sh.az);
            if (dot > limit) {
              const push = dot - limit;
              nx -= (sh.ax / Math.hypot(sh.ax, sh.az)) * push * 0.90;
              nz -= (sh.az / Math.hypot(sh.ax, sh.az)) * push * 0.90;
            }
          }
        }
        pos.setX(i, nx);
        pos.setZ(i, nz);
      }
    }
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mesaMaterial);
    m.frustumCulled = false;
    return m;
  };

  // Multi-spire sandstone monolith complexes anchored along mid-canyon bends & sunset horizon
  // Rising 240-310m ABOVE the 585m plateau rim so towering spires frame the sky (image_2.png)
  const spireAnchorX = startSample.riverCenter.x;
  const spireAnchorZ = startSample.riverCenter.z;
  const spireSpecs = [
    { dx: -120, dz: -760,  baseR: 195, h: 835 }, // Towering central-left monolith visible from upper trail!
    { dx: 420,  dz: -1350, baseR: 250, h: 870 }, // Opposite canyon rim temple pinnacle
    { dx: -260, dz: -1950, baseR: 270, h: 885 }, // Mid-canyon castle spire
    { dx: 520,  dz: -2750, baseR: 380, h: 840 },
    { dx: -540, dz: -3050, baseR: 400, h: 820 },
    { dx: 120,  dz: -3850, baseR: 520, h: 850 },
  ];

  for (let m = 0; m < spireSpecs.length; m++) {
    const spec = spireSpecs[m];
    const cluster = new THREE.Group();
    cluster.position.set(spireAnchorX + spec.dx, -10, spireAnchorZ + spec.dz);

    // Main central spire
    const main = createCraggyPillar(spec.baseR * 0.16, spec.baseR, spec.h, m * 17.3);
    main.position.y = spec.h * 0.5;
    cluster.add(main);

    // Flanking secondary craggy shoulders at stepped lower heights
    for (let k = 0; k < 3; k++) {
      const ang = (k * Math.PI * 2) / 3 + m * 0.9;
      const subH = spec.h * (0.48 + k * 0.14);
      const sub = createCraggyPillar(spec.baseR * 0.12, spec.baseR * 0.62, subH, m * 17.3 + k * 5.7);
      sub.position.set(
        Math.cos(ang) * spec.baseR * 0.44,
        subH * 0.5,
        Math.sin(ang) * spec.baseR * 0.44
      );
      cluster.add(sub);
    }

    group.add(cluster);
  }

  // Far horizon desert rim escarpment & distant mountain range silhouette (image.png)
  const rimCols = 64;
  const rimSpan = 7200;
  const rimPos = new Float32Array(rimCols * 2 * 3);
  const rimIdx: number[] = [];
  for (let i = 0; i < rimCols; i++) {
    const frac = i / (rimCols - 1);
    const rx = anchorX + (frac - 0.5) * rimSpan;
    const rz = anchorZ - 4750 + Math.sin(frac * Math.PI * 3.0) * 350;
    const ridgeH =
      620 +
      path.noise.ridgeNoise2D(frac * 9.0, 1.4) * 210 +
      path.noise.fbm2D(frac * 18.0, 4.2, 3) * 90;

    // Base row
    rimPos[i * 6] = rx;
    rimPos[i * 6 + 1] = 20;
    rimPos[i * 6 + 2] = rz + 420;
    // Crest row
    rimPos[i * 6 + 3] = rx;
    rimPos[i * 6 + 4] = ridgeH;
    rimPos[i * 6 + 5] = rz;
  }
  for (let i = 0; i < rimCols - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    rimIdx.push(a, c, b, b, c, d);
  }
  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute('position', new THREE.BufferAttribute(rimPos, 3));
  rimGeo.setIndex(rimIdx);
  rimGeo.computeVertexNormals();
  const rimMesh = new THREE.Mesh(rimGeo, mesaMaterial);
  rimMesh.frustumCulled = false;
  group.add(rimMesh);
}
