import * as THREE from 'three';
import { CanyonPath, DualWallRowSample } from './CanyonPath';
import {
  canyonCliffAndTalusProfile,
  computeStrataCoord,
  strataWallProfile,
} from './StrataProfile';
import {
  CanyonShaderUniforms,
  applyCanyonAerialHaze,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';
import { buildCanyonBridges, CanyonBridgesRig } from './BridgeBuilder';

interface CanyonChunk {
  sStart: number;
  sEnd: number;
  mesh: THREE.Mesh;
}

export interface CanyonWorldGeometry {
  group: THREE.Group;
  chunks: CanyonChunk[];
  bridges: CanyonBridgesRig;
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
 * immediately flanking the riding trail (works identically on both Left and Right canyon walls).
 */
function heroCliffSlabDisplacement(
  s: number,
  heightAboveTrail: number,
  path: CanyonPath,
  sideSeed = 0
): {
  protrusion: number;
  yJitter: number;
} {
  const toeFade = smoothstep(0.0, 1.35, heightAboveTrail);
  if (toeFade <= 0.001) return { protrusion: 0, yJitter: 0 };

  const sOff = s + sideSeed * 137.4;
  const bedWarp = path.noise.fbm2D(sOff * 0.014, heightAboveTrail * 0.024, 2) * 3.4;
  const hBed = heightAboveTrail + bedWarp;
  // 5.8m macro slab period (~2.8 vertical rings per slab at 18 hero cols) prevents Nyquist pillow aliasing
  const bedPeriod = 5.8;
  const bedIndex = Math.floor(hBed / bedPeriod);
  const bedPhase = fract(hBed / bedPeriod);

  const slabShelf =
    smoothstep(0.08, 0.24, bedPhase) * (1.0 - smoothstep(0.84, 0.99, bedPhase) * 0.45);
  const undercut = (1.0 - smoothstep(0.0, 0.20, bedPhase)) * -1.45;

  const blockFreq = 0.072 + (Math.abs(bedIndex) % 3) * 0.024;
  const bs = sOff * blockFreq + bedIndex * 4.37;
  const bIdx = Math.floor(bs);
  const bFrac = fract(bs);
  const jointNotch = smoothstep(0.0, 0.14, bFrac) * smoothstep(1.0, 0.86, bFrac);
  const blockTone = hash11(bIdx + bedIndex * 19.1 + sideSeed * 7.3);
  const blockProtrude = 1.15 + blockTone * 2.15;

  const buttress =
    Math.pow(path.noise.ridgeNoise2D(sOff * 0.028, bedIndex * 0.55 + sideSeed), 1.45) * 2.6;

  const rawProtrusion =
    (slabShelf * blockProtrude * jointNotch + undercut + buttress * 0.58) * toeFade;
  const yJitter = (blockTone - 0.5) * 0.44 * toeFade;
  return { protrusion: rawProtrusion, yJitter };
}

export function buildCanyonWorld(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms
): CanyonWorldGeometry {
  const group = new THREE.Group();
  const rockMaterial = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: true,
    keySuffix: 'canyon-trail',
  });
  const mesaMaterial = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: false,
    keySuffix: 'canyon-mesa',
  });

  const chunks: CanyonChunk[] = [];
  const totalGenStart = -56;
  const totalGenEnd = path.totalLength + 112;
  const chunkCount = 16;
  const chunkSpan = (totalGenEnd - totalGenStart) / chunkCount;
  const sStep = 2.1;

  // Symmetric 131-column dual-wall cross-section: 18 hero rings (~2.1m vertical pitch matching sStep)
  // and 24 upper-wall rings per side so close & mid-distance cliffs hold crisp sandstone ledges without aliasing.
  const leftPlateauCols = 3;
  const leftUpperCols = 24;
  const leftHeroCols = 18;
  const leftTrailCols = 6;
  const leftDropCols = 13;
  const riverCols = 3;
  const rightDropCols = 13;
  const rightTrailCols = 6;
  const rightHeroCols = 18;
  const rightUpperCols = 24;
  const rightPlateauCols = 3;
  const totalCols =
    leftPlateauCols +
    leftUpperCols +
    leftHeroCols +
    leftTrailCols +
    leftDropCols +
    riverCols +
    rightDropCols +
    rightTrailCols +
    rightHeroCols +
    rightUpperCols +
    rightPlateauCols; // 131

  const sampleDualClamped = (s: number): DualWallRowSample => {
    if (s >= 0 && s <= path.totalLength) return path.sampleDualWall(s);
    const clamped = s < 0 ? 0 : path.totalLength;
    const base = path.sampleDualWall(clamped);
    const ps = path.samplePath(clamped, 'main');
    const ds = s - clamped;
    return {
      ...base,
      s,
      riverCenter: base.riverCenter.clone().addScaledVector(ps.tangent2D, ds),
      leftPos: base.leftPos.clone().addScaledVector(ps.tangent2D, ds),
      rightPos: base.rightPos.clone().addScaledVector(ps.tangent2D, ds),
      leftY: s < 0 ? base.leftY : Math.max(8.5, base.leftY - ds * 0.02),
      rightY: s < 0 ? base.rightY : Math.max(8.5, base.rightY - ds * 0.02),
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
    const numRowsExt = numRows + 2;

    const positions = new Float32Array(numRowsExt * totalCols * 3);
    const trailInfos = new Float32Array(numRowsExt * totalCols * 2);
    const geoMetas = new Float32Array(numRowsExt * totalCols * 3);
    const uvs = new Float32Array(numRowsExt * totalCols * 2);
    const indices: number[] = [];

    for (let r = 0; r < numRowsExt; r++) {
      const s = sStart + (r - 1) * actualStep;
      const dw = sampleDualClamped(s);
      const rRight = dw.riverRight2D;

      const leftRimY = 588 + path.noise.noise2D(s * 0.0035, 1.7) * 22;
      const rightRimY = 584 + path.noise.noise2D(s * 0.0032, 44.2) * 26;

      // River channel & flanking sandy point bars
      const riverLeftX = dw.riverCenter.x - rRight.x * dw.riverHalfWidth;
      const riverLeftZ = dw.riverCenter.z - rRight.z * dw.riverHalfWidth;
      const riverRightX = dw.riverCenter.x + rRight.x * dw.riverHalfWidth;
      const riverRightZ = dw.riverCenter.z + rRight.z * dw.riverHalfWidth;

      const leftBarWidth = 9.5 + Math.max(0, path.noise.noise2D(s * 0.012, 8.2)) * 11.0;
      const rightBarWidth = 10.0 + Math.max(0, path.noise.noise2D(s * 0.011, 29.5)) * 12.0;
      const leftBarEdgeX = riverLeftX - rRight.x * leftBarWidth;
      const leftBarEdgeZ = riverLeftZ - rRight.z * leftBarWidth;
      const rightBarEdgeX = riverRightX + rRight.x * rightBarWidth;
      const rightBarEdgeZ = riverRightZ + rRight.z * rightBarWidth;

      // Active shelf geometry on Left Wall (collapses smoothly into natural cliff/talus when inactive)
      const wL = dw.leftShelfWeight;
      const effLeftHW = dw.leftHalfWidth * wL;
      const effLeftFlare = dw.leftExtraOuterWidth * wL;
      const leftPadIn = 0.85 * wL;
      const leftPadOut = 0.65 * wL;
      const leftInnerX = dw.leftPos.x - rRight.x * (effLeftHW + leftPadIn);
      const leftInnerZ = dw.leftPos.z - rRight.z * (effLeftHW + leftPadIn);
      const leftOuterX = dw.leftPos.x + rRight.x * (effLeftHW + effLeftFlare + leftPadOut);
      const leftOuterZ = dw.leftPos.z + rRight.z * (effLeftHW + effLeftFlare + leftPadOut);

      // Active shelf geometry on Right Wall (river/gorge edge is -rRight, cliff wall toe is +rRight!)
      const wR = dw.rightShelfWeight;
      const effRightHW = dw.rightHalfWidth * wR;
      const effRightFlare = dw.rightExtraInnerWidth * wR;
      const rightPadIn = 0.65 * wR;
      const rightPadOut = 0.85 * wR;
      const rightInnerX = dw.rightPos.x - rRight.x * (effRightHW + effRightFlare + rightPadIn);
      const rightInnerZ = dw.rightPos.z - rRight.z * (effRightHW + effRightFlare + rightPadIn);
      const rightOuterX = dw.rightPos.x + rRight.x * (effRightHW + rightPadOut);
      const rightOuterZ = dw.rightPos.z + rRight.z * (effRightHW + rightPadOut);

      // Tributary side-canyon alcoves & talus cone tops on BOTH walls (stronger where wall is vista-only)
      const leftSideDrain = Math.max(0, path.noise.fbm2D(s * 0.0036, 61.7, 3) + 0.06);
      const leftSideCut = Math.pow(leftSideDrain, 1.45) * (95.0 + (1.0 - wL) * 125.0);
      const leftTalusTop = Math.max(0.28, Math.min(0.58, 0.38 + leftSideDrain * 0.22));

      const rightSideDrain = Math.max(0, path.noise.fbm2D(s * 0.0034, 17.3, 3) + 0.08);
      const rightSideCut = Math.pow(rightSideDrain, 1.45) * (105.0 + (1.0 - wR) * 135.0);
      const rightTalusTop = Math.max(0.28, Math.min(0.60, 0.40 + rightSideDrain * 0.24));

      const totalLeftWallH = Math.max(38, leftRimY - dw.leftY);
      const leftHeroTopH = Math.min(totalLeftWallH * 0.78, 38.0);
      const heroBaseRetreat = 12.5;
      const leftUpperSpan = Math.max(42, (totalLeftWallH - leftHeroTopH) * 0.38) + leftSideCut;

      const totalRightWallH = Math.max(38, rightRimY - dw.rightY);
      const rightHeroTopH = Math.min(totalRightWallH * 0.78, 38.0);
      const rightUpperSpan = Math.max(44, (totalRightWallH - rightHeroTopH) * 0.40) + rightSideCut;

      // Sharpened angular headland buttress helper (quantizes smooth noise into flat-faced sandstone prows & V-notches)
      const angularButtress = (nVal: number) => {
        const q = Math.round(nVal * 3.5) / 3.5;
        return nVal * 0.42 + q * 0.58;
      };

      const plateauSteps = [340, 145, 22];
      let col = 0;

      const writeVert = (
        wx: number,
        wy: number,
        wz: number,
        tLat: number,
        tMask: number,
        talus: number
      ) => {
        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 2] = tLat;
        trailInfos[idx * 2 + 1] = tMask;
        geoMetas[idx * 3] = talus;
        uvs[idx * 2] = col / (totalCols - 1);
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      };

      const inactiveL = 1.0 - wL;
      const bandHalfYL = 3.4 * inactiveL;
      const bandHalfXL = 1.35 * inactiveL;
      const inactiveR = 1.0 - wR;
      const bandHalfYR = 3.4 * inactiveR;
      const bandHalfXR = 1.35 * inactiveR;

      // --- 1. LEFT DESERT PLATEAU RIM ---
      for (let i = 0; i < leftPlateauCols; i++) {
        const distOut = bandHalfXL + heroBaseRetreat + leftUpperSpan + plateauSteps[i];
        const wx = leftInnerX - rRight.x * distOut;
        const wz = leftInnerZ - rRight.z * distOut;
        const relief = path.noise.fbm2D(wx * 0.0055, wz * 0.0055, 3) * 16.0;
        const wy = leftRimY + relief * (1.0 - i / leftPlateauCols);
        writeVert(wx, wy, wz, -1.2, 0.0, 0.0);
      }

      // --- 2. LEFT UPPER GEOLOGY-COUPLED CLIFFS & SIDE-CANYON AMPHITHEATERS ---
      for (let i = 0; i < leftUpperCols; i++) {
        const rawU = 1.0 - i / leftUpperCols;
        // Pack vertical rings tighter in the lower/mid cliff zone (u^1.22) so hero->upper transition is seamless
        const u = Math.pow(rawU, 1.22);
        const wy = dw.leftY + leftHeroTopH + u * (totalLeftWallH - leftHeroTopH);
        const approxX = leftInnerX - rRight.x * (bandHalfXL + heroBaseRetreat + u * leftUpperSpan);
        const approxZ = leftInnerZ - rRight.z * (bandHalfXL + heroBaseRetreat + u * leftUpperSpan);
        const st = computeStrataCoord(approxX, wy, approxZ);
        // Upper wall above the hero cliff sits on bedrock benches (no mid-wall talus cone smeared on top of a cliff!)
        const upperTalusTop = inactiveL * leftTalusTop * 0.55;
        const stepped = canyonCliffAndTalusProfile(
          u,
          path.noise.noise2D(s * 0.015, u * 3.2),
          upperTalusTop,
          st
        );
        const tierPhase = Math.floor(st * 6.0);
        const rawSpur = path.noise.fbm2D(s * 0.014 + tierPhase * 9.7, u * 2.6 + 3.1, 2);
        const cragRib = (path.noise.ridgeNoise2D(s * 0.042, st * 4.0 + 1.7) - 0.45) * 9.5;
        const spurs = (angularButtress(rawSpur) * 24.0 + cragRib) * smoothstep(0.04, 0.28, u) * (1.0 - smoothstep(0.88, 1.0, u) * 0.6);
        // Blend slab displacement across the lowest 14m of upperCols so hero->upper join has zero horizontal crease!
        const joinFade = 1.0 - smoothstep(0.0, 14.0, u * (totalLeftWallH - leftHeroTopH));
        const joinSlab = joinFade > 0.01 ? heroCliffSlabDisplacement(s, leftHeroTopH + u * 14.0, path, 0).protrusion * joinFade : 0;
        const distFromToe =
          bandHalfXL +
          Math.max(
            heroBaseRetreat * 0.75,
            heroBaseRetreat + stepped * leftUpperSpan + spurs - joinSlab
          );
        const wx = leftInnerX - rRight.x * distFromToe;
        const wz = leftInnerZ - rRight.z * distFromToe;
        const talus = inactiveL * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42;
        writeVert(wx, wy, wz, -1.2, 0.0, talus);
      }

      // --- 3. LEFT HERO 3D-DISPLACED SANDSTONE CLIFF (0..38m above Left Shelf) ---
      for (let i = 0; i < leftHeroCols; i++) {
        const u = 1.0 - i / leftHeroCols;
        const hAbove = bandHalfYL + u * (leftHeroTopH - bandHalfYL);
        const baseStep = Math.pow(u, 1.12) * heroBaseRetreat;
        const slab = heroCliffSlabDisplacement(s, hAbove, path, 0);
        // Smoothly fade slab relief near inactive join so drop->trail->hero slope has zero bevel crease
        const inactiveSmooth = wL + inactiveL * smoothstep(0.08, 0.35, u);
        const safeProtrude = Math.min(baseStep * 0.82, Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wL) * inactiveSmooth));
        const distLeft = bandHalfXL + Math.max(0.15, baseStep - safeProtrude);
        const wx = leftInnerX - rRight.x * distLeft;
        const wz = leftInnerZ - rRight.z * distLeft;
        const wy = dw.leftY + hAbove + slab.yJitter * (0.4 + 0.6 * wL) * inactiveSmooth;
        const skirtSand = wL * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, -1.1, skirtSand, 0.0);
      }

      // --- 4. LEFT TRAIL LEDGE SHELF (blends smoothly into continuous cliff rock when inactive) ---
      for (let i = 0; i < leftTrailCols; i++) {
        const frac = i / (leftTrailCols - 1);
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXL;
        const slopeOffY = (0.5 - frac) * 2.0 * bandHalfYL;
        const wx = leftInnerX + (leftOuterX - leftInnerX) * frac + rRight.x * slopeOffX;
        const wz = leftInnerZ + (leftOuterZ - leftInnerZ) * frac + rRight.z * slopeOffX;
        const innerBerm = latNorm < -0.78 ? Math.pow((-latNorm - 0.78) / 0.22, 1.6) * 0.38 * wL : 0.0;
        // Craggy fractured caprock outer lip relief outside the tire zone
        const outerLipCrag =
          i === leftTrailCols - 1
            ? path.noise.noise2D(s * 0.38, 12.4) * 0.14 * wL
            : path.noise.noise2D(s * 0.32, frac * 3.0) * 0.03 * wL;
        const wy = dw.leftY + innerBerm + outerLipCrag + slopeOffY;
        writeVert(wx, wy, wz, latNorm, wL, 0.0);
      }

      // --- 5. LEFT OUTER CLIFF DROP + CONICAL TALUS APRON + LEFT RIVER POINT BAR ---
      const leftDropTopY = dw.leftY - bandHalfYL;
      const leftDropStartX = leftOuterX + rRight.x * bandHalfXL;
      const leftDropStartZ = leftOuterZ + rRight.z * bandHalfXL;
      const leftDropH = Math.max(0.5, leftDropTopY - (dw.riverY + 0.35));
      const leftDropSpan = Math.hypot(leftBarEdgeX - leftDropStartX, leftBarEdgeZ - leftDropStartZ);
      for (let i = 0; i < leftDropCols; i++) {
        if (i >= leftDropCols - 2) {
          const barU = i === leftDropCols - 2 ? 0.5 : 1.0;
          const wx = leftBarEdgeX + (riverLeftX - leftBarEdgeX) * barU;
          const wz = leftBarEdgeZ + (riverLeftZ - leftBarEdgeZ) * barU;
          const hAboveRiver = (1.0 - barU) * 0.55 + (barU === 1.0 ? 0.04 : 0.12);
          const wy = dw.riverY + (barU === 1.0 ? -0.25 : hAboveRiver);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          const wallFrac = (i + 1) / (leftDropCols - 2);
          const hNorm = 1.0 - wallFrac;
          const wy = dw.riverY + 0.45 + hNorm * leftDropH;
          const approxX = leftDropStartX + (leftBarEdgeX - leftDropStartX) * wallFrac;
          const approxZ = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * wallFrac;
          const st = computeStrataCoord(approxX, wy, approxZ);
          const profile = canyonCliffAndTalusProfile(
            hNorm,
            path.noise.noise2D(s * 0.018, hNorm * 3.0 + 7.0),
            leftTalusTop,
            st
          );
          const horizProg = 1.0 - profile;
          const gullyRib =
            path.noise.ridgeNoise2D(s * 0.045, wallFrac * 2.2 + 5.1) *
            Math.min(8.0, leftDropSpan * 0.15) *
            Math.sin(wallFrac * Math.PI);
          const wx = leftDropStartX + (leftBarEdgeX - leftDropStartX) * horizProg + rRight.x * gullyRib;
          const wz = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * horizProg + rRight.z * gullyRib;
          const talus = (1.0 - smoothstep(leftTalusTop - 0.06, leftTalusTop + 0.06, hNorm)) * (dw.leftY > 95 ? 0.90 : 0.40);
          const toeSand = hNorm < 0.12 ? (1.0 - hNorm / 0.12) * 0.55 : 0.0;
          writeVert(wx, wy, wz, toeSand > 0.05 ? 2.0 + Math.max(0, wy - dw.riverY) : 1.2, toeSand, talus);
        }
      }

      // --- 6. RIVER CHANNEL BED ---
      for (let i = 0; i < riverCols; i++) {
        const frac = i / (riverCols - 1);
        const wx = riverLeftX + (riverRightX - riverLeftX) * frac;
        const wz = riverLeftZ + (riverRightZ - riverLeftZ) * frac;
        const wy = dw.riverY - 2.2 - Math.sin(frac * Math.PI) * 1.6;
        writeVert(wx, wy, wz, 2.0, 0.0, 0.0);
      }

      // --- 7. RIGHT RIVER POINT BAR + CONICAL TALUS APRON + RIGHT OUTER CLIFF DROP ---
      const rightDropTopY = dw.rightY - bandHalfYR;
      const rightDropEndX = rightInnerX - rRight.x * bandHalfXR;
      const rightDropEndZ = rightInnerZ - rRight.z * bandHalfXR;
      const rightDropH = Math.max(0.5, rightDropTopY - (dw.riverY + 0.35));
      const rightDropSpan = Math.hypot(rightDropEndX - rightBarEdgeX, rightDropEndZ - rightBarEdgeZ);
      for (let i = 0; i < rightDropCols; i++) {
        if (i < 2) {
          // Right river point bar (i=0 at water's edge -> i=1 mid-bar)
          const barU = i === 0 ? 0.0 : 0.55;
          const wx = riverRightX + (rightBarEdgeX - riverRightX) * barU;
          const wz = riverRightZ + (rightBarEdgeZ - riverRightZ) * barU;
          const wy = dw.riverY + (i === 0 ? -0.25 : 0.42);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          // Ascend from rightBarEdge up to rightDropEnd (gorge lip of Right Wall shelf)
          const slopeSteps = rightDropCols - 2;
          const hNorm = (i - 1) / (slopeSteps + 0.05);
          const wy = dw.riverY + 0.45 + hNorm * rightDropH;
          const approxX = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * hNorm;
          const approxZ = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * hNorm;
          const st = computeStrataCoord(approxX, wy, approxZ);
          const profile = canyonCliffAndTalusProfile(
            hNorm,
            path.noise.noise2D(s * 0.016, hNorm * 3.0 + 21.0),
            rightTalusTop,
            st
          );
          const gullyRib =
            path.noise.ridgeNoise2D(s * 0.044, hNorm * 2.2 + 15.1) *
            Math.min(8.5, rightDropSpan * 0.15) *
            Math.sin(hNorm * Math.PI);
          const wx = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * profile - rRight.x * gullyRib;
          const wz = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * profile - rRight.z * gullyRib;
          const talus = (1.0 - smoothstep(rightTalusTop - 0.06, rightTalusTop + 0.06, hNorm)) * (dw.rightY > 95 ? 0.92 : 0.42);
          const toeSand = hNorm < 0.12 ? (1.0 - hNorm / 0.12) * 0.55 : 0.0;
          writeVert(wx, wy, wz, toeSand > 0.05 ? 2.0 + Math.max(0, wy - dw.riverY) : -1.2, toeSand, talus);
        }
      }

      // --- 8. RIGHT TRAIL LEDGE SHELF (blends smoothly into continuous cliff rock when inactive) ---
      for (let i = 0; i < rightTrailCols; i++) {
        const frac = i / (rightTrailCols - 1);
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXR;
        const slopeOffY = (frac - 0.5) * 2.0 * bandHalfYR;
        const wx = rightInnerX + (rightOuterX - rightInnerX) * frac + rRight.x * slopeOffX;
        const wz = rightInnerZ + (rightOuterZ - rightInnerZ) * frac + rRight.z * slopeOffX;
        // On the Right Wall, the cliff toe is at latNorm -> +1.0, and gorge lip is at latNorm -> -1.0!
        const wallBerm = latNorm > 0.78 ? Math.pow((latNorm - 0.78) / 0.22, 1.6) * 0.38 * wR : 0.0;
        const gorgeLipCrag =
          i === 0
            ? path.noise.noise2D(s * 0.38, 41.7) * 0.14 * wR
            : path.noise.noise2D(s * 0.32, frac * 3.0 + 9.0) * 0.03 * wR;
        const wy = dw.rightY + wallBerm + gorgeLipCrag + slopeOffY;
        writeVert(wx, wy, wz, latNorm, wR, 0.0);
      }

      // --- 9. RIGHT HERO 3D-DISPLACED SANDSTONE CLIFF (0..38m above Right Shelf) ---
      for (let i = 0; i < rightHeroCols; i++) {
        const u = (i + 1) / rightHeroCols;
        const hAbove = bandHalfYR + u * (rightHeroTopH - bandHalfYR);
        const baseStep = Math.pow(u, 1.12) * heroBaseRetreat;
        const slab = heroCliffSlabDisplacement(s, hAbove, path, 1);
        const inactiveSmooth = wR + inactiveR * smoothstep(0.08, 0.35, u);
        const safeProtrude = Math.min(baseStep * 0.82, Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wR) * inactiveSmooth));
        const distRight = bandHalfXR + Math.max(0.15, baseStep - safeProtrude);
        const wx = rightOuterX + rRight.x * distRight;
        const wz = rightOuterZ + rRight.z * distRight;
        const wy = dw.rightY + hAbove + slab.yJitter * (0.4 + 0.6 * wR) * inactiveSmooth;
        const skirtSand = wR * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, 1.1, skirtSand, 0.0);
      }

      // --- 10. RIGHT UPPER GEOLOGY-COUPLED CLIFFS & SIDE-CANYON AMPHITHEATERS ---
      for (let i = 0; i < rightUpperCols; i++) {
        const rawU = (i + 1) / rightUpperCols;
        const u = Math.pow(rawU, 1.22);
        const wy = dw.rightY + rightHeroTopH + u * (totalRightWallH - rightHeroTopH);
        const approxX = rightOuterX + rRight.x * (bandHalfXR + heroBaseRetreat + u * rightUpperSpan);
        const approxZ = rightOuterZ + rRight.z * (bandHalfXR + heroBaseRetreat + u * rightUpperSpan);
        const st = computeStrataCoord(approxX, wy, approxZ);
        const upperTalusTop = inactiveR * rightTalusTop * 0.55;
        const stepped = canyonCliffAndTalusProfile(
          u,
          path.noise.noise2D(s * 0.011, u * 3.2 + 21.0),
          upperTalusTop,
          st
        );
        const tierPhase = Math.floor(st * 6.0);
        const rawSpur = path.noise.fbm2D(s * 0.013 + tierPhase * 11.3, u * 2.6 + 7.1, 2);
        const cragRib = (path.noise.ridgeNoise2D(s * 0.041 + 5.3, st * 4.0 + 8.2) - 0.45) * 10.5;
        const tierSpurs =
          (angularButtress(rawSpur) * 28.0 + cragRib) * smoothstep(0.04, 0.28, u) * (1.0 - smoothstep(0.88, 1.0, u) * 0.6);
        const joinFade = 1.0 - smoothstep(0.0, 14.0, u * (totalRightWallH - rightHeroTopH));
        const joinSlab = joinFade > 0.01 ? heroCliffSlabDisplacement(s, rightHeroTopH + u * 14.0, path, 1).protrusion * joinFade : 0;
        const distOut =
          bandHalfXR +
          Math.max(
            heroBaseRetreat * 0.75,
            heroBaseRetreat + stepped * rightUpperSpan + tierSpurs - joinSlab
          );
        const wx = rightOuterX + rRight.x * distOut;
        const wz = rightOuterZ + rRight.z * distOut;
        const talus = inactiveR * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42;
        writeVert(wx, wy, wz, 1.2, 0.0, talus);
      }

      // --- 11. RIGHT DESERT PLATEAU RIM ---
      for (let i = 0; i < rightPlateauCols; i++) {
        const pStep = plateauSteps[rightPlateauCols - 1 - i];
        const distOut = bandHalfXR + heroBaseRetreat + rightUpperSpan + pStep;
        const wx = rightOuterX + rRight.x * distOut;
        const wz = rightOuterZ + rRight.z * distOut;
        const relief = path.noise.fbm2D(wx * 0.005, wz * 0.005, 3) * 16.0;
        const wy = rightRimY + relief * ((i + 1) / rightPlateauCols);
        writeVert(wx, wy, wz, 1.2, 0.0, 0.0);
      }
    }

    for (let r = 0; r < numRowsExt - 1; r++) {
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

  // Bake kilometer-scale directional sun shadows & multi-azimuth sky-view ambient occlusion
  bakeMacroCanyonShadows(pendingChunks, uniforms.uSunDir.value);

  for (const pc of pendingChunks) {
    const extGeo = new THREE.BufferGeometry();
    extGeo.setAttribute('position', new THREE.BufferAttribute(pc.positions, 3));
    extGeo.setIndex(pc.indices);
    extGeo.computeVertexNormals();
    const extNormals = extGeo.getAttribute('normal').array as Float32Array;
    extGeo.dispose();

    const trim = (arr: Float32Array, itemSize: number) =>
      arr.slice(totalCols * itemSize, (pc.numRows + 1) * totalCols * itemSize);

    const indices: number[] = [];
    for (let r = 0; r < pc.numRows - 1; r++) {
      for (let c = 0; c < totalCols - 1; c++) {
        const a = r * totalCols + c;
        const b = a + 1;
        const d = (r + 1) * totalCols + c;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(trim(pc.positions, 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(trim(extNormals, 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(trim(pc.uvs, 2), 2));
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trim(pc.trailInfos, 2), 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(trim(pc.geoMetas, 3), 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
    chunks.push({ sStart: pc.sStart, sEnd: pc.sEnd, mesh });
  }

  const bridges = buildCanyonBridges(path, rockMaterial, uniforms);
  group.add(bridges.group);

  buildKickerMeshes(path, rockMaterial, uniforms, group);
  buildDropLipMeshes(path, rockMaterial, uniforms, group);
  buildStartAndFinishLandmarks(path, uniforms, group);
  buildHorizonMesas(path, mesaMaterial, group);

  return {
    group,
    chunks,
    bridges,
    rockMaterial,
    mesaMaterial,
    updateVisibility(playerS: number) {
      for (const chunk of chunks) {
        const visible = chunk.sEnd >= playerS - 180 && chunk.sStart <= playerS + 1280;
        chunk.mesh.visible = visible;
        chunk.mesh.castShadow = visible && chunk.sEnd >= playerS - 75 && chunk.sStart <= playerS + 75;
      }
    },
    dispose() {
      for (const c of chunks) c.mesh.geometry.dispose();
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
  group: THREE.Group
): void {
  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    roughness: 0.9,
    metalness: 0.03,
    color: 0xb89c80,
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

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    const psEnd = path.samplePath(k.sEnd, k.branch);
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
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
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

  const gw = 420;
  const gh = 720;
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

  // 18 progressive raymarch distances with soft penumbra so distant canyon wall shadows have zero stepping
  const marchDists = [
    10, 18, 28, 40, 54, 70, 88, 108, 130, 155, 182, 212, 245, 280, 318, 360, 405, 455,
  ];
  const sx = sunDir.x;
  const sy = sunDir.y;
  const sz = sunDir.z;

  // 8 azimuth rays x 3 horizon distances for true canyon sky-view ambient occlusion
  const azDirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [0.707, 0.707],
    [-0.707, 0.707],
    [0.707, -0.707],
    [-0.707, -0.707],
  ];
  const aoRadii = [34, 82, 160];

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
          const occ = (demY - rayY - 1.4) / (3.4 + t * 0.036);
          if (occ > shadowDeficit) {
            shadowDeficit = occ > 0.88 ? 0.88 : occ;
          }
        }
      }

      // Horizon-angle sky-view occlusion: deep inner gorge & box alcoves see much less sky than rims
      let sinHorizonSum = 0;
      for (let a = 0; a < 8; a++) {
        const dx = azDirs[a][0];
        const dz = azDirs[a][1];
        let maxSinH = 0;
        for (let rIdx = 0; rIdx < 3; rIdx++) {
          const rad = aoRadii[rIdx];
          const h = sampleDem(wx + dx * rad, wz + dz * rad);
          if (h > wy + 1.0) {
            const dh = h - wy;
            const sinH = dh / Math.hypot(dh, rad);
            if (sinH > maxSinH) maxSinH = sinH;
          }
        }
        sinHorizonSum += maxSinH;
      }
      const skyDeficit = Math.min(0.60, (sinHorizonSum / 8.0) * 0.76);

      meta[v * 3 + 1] = shadowDeficit;
      meta[v * 3 + 2] = skyDeficit;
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
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0xb89c80,
    roughness: 0.9,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'drop-plank');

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
    const ps = path.samplePath(s, 'main');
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
 * Builds geology-coupled, flat-topped stepped Colorado Plateau sandstone buttes, temples & mesas
 * (eliminating smooth cone silhouettes in favor of crisp caprock table-tops and stepped benches).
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
        const retreat = strataWallProfile(hNorm, warp, st);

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
    const m = new THREE.Mesh(geo, mesaMaterial);
    m.frustumCulled = false;
    return m;
  };

  // Stepped Grand Canyon temples & flat-topped sandstone buttes framing canyon bends
  const spireAnchorX = startSample.riverCenter.x;
  const spireAnchorZ = startSample.riverCenter.z;
  const butteSpecs = [
    { dx: -210, dz: -820, baseR: 185, topRatio: 0.44, h: 645, elong: 1.35, yaw: 0.4 },
    { dx: 440, dz: -1380, baseR: 245, topRatio: 0.48, h: 675, elong: 1.45, yaw: -0.5 },
    { dx: -310, dz: -1980, baseR: 265, topRatio: 0.42, h: 690, elong: 1.30, yaw: 0.8 },
    { dx: 540, dz: -2760, baseR: 360, topRatio: 0.52, h: 660, elong: 1.55, yaw: -0.3 },
    { dx: -560, dz: -3080, baseR: 390, topRatio: 0.50, h: 650, elong: 1.50, yaw: 0.6 },
    { dx: 120, dz: -3860, baseR: 500, topRatio: 0.54, h: 680, elong: 1.65, yaw: 0.15 },
  ];

  for (let m = 0; m < butteSpecs.length; m++) {
    const spec = butteSpecs[m];
    const wx = spireAnchorX + spec.dx;
    const wz = spireAnchorZ + spec.dz;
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
      path.noise.ridgeNoise2D(frac * 8.5, 1.4) * 85 +
      path.noise.fbm2D(frac * 16.0, 4.2, 3) * 45;

    for (let r = 0; r < rimRows; r++) {
      const u = r / (rimRows - 1);
      const wy = 18 + u * (crestH - 18);
      const st = computeStrataCoord(rx, Math.min(590, wy), baseZ);
      const retreat = strataWallProfile(u, 0, st);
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
  const rimMesh = new THREE.Mesh(rimGeo, mesaMaterial);
  rimMesh.frustumCulled = false;
  group.add(rimMesh);
}
