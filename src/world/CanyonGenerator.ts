import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import { CanyonPath, DualWallRowSample } from './CanyonPath';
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
import type {
  SolidStructureColliderData,
  TerrainChunkColliderData,
} from './WorldObstacles';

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
  uniforms: CanyonShaderUniforms,
  theme?: CanyonTheme,
  strataColumn?: StrataColumn
): CanyonWorldGeometry {
  const effTheme = theme ?? path.theme;
  const strataCol = strataColumn ?? createStrataColumn(effTheme.formations, path.seed);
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

  const chunks: CanyonChunk[] = [];
  const totalGenStart = -56;
  const totalGenEnd = path.totalLength + 112;
  const chunkCount = 16;
  const chunkSpan = (totalGenEnd - totalGenStart) / chunkCount;
  const sStep = 2.1;

  // Symmetric 155-column dual-wall cross-section: 25 lower-gorge drop rings per side (23 wall + 2 bar)
  // so inner-gorge cliffs hold real stepped terraces, V-ravines, and angular rock bastions below the run.
  const leftPlateauCols = 3;
  const leftUpperCols = 24;
  const leftHeroCols = 18;
  const leftTrailCols = 6;
  const leftDropCols = 25;
  const riverCols = 3;
  const rightDropCols = 25;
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
    rightPlateauCols; // 155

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
  const riverProfiles: { s: number; pts: { d: number; y: number }[] }[] = [];
  const riverProfileColStart =
    leftPlateauCols + leftUpperCols + leftHeroCols + leftTrailCols + leftDropCols - 5;
  const riverProfileColCount = 5 + riverCols + 5; // 13 cross-section vertices spanning both banks + riverbed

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

      const leftRimY = Math.max(562, 588 + effTheme.rimHeightOffset + path.noise.noise2D(s * 0.0035, 1.7) * 24);
      const rightRimY = Math.max(560, 584 + effTheme.rimHeightOffset + path.noise.noise2D(s * 0.0032, 44.2) * 28);

      // Compute exact trail-perpendicular right vectors on Left & Right walls so active trail shelves
      // align 1:1 with BikePhysics.toWorld(s, d, y) on sharp curves, headlands, and Strata Drops!
      const dwPrev = sampleDualClamped(s - 3);
      const dwNext = sampleDualClamped(s + 3);
      const ltx = dwNext.leftPos.x - dwPrev.leftPos.x;
      const ltz = dwNext.leftPos.z - dwPrev.leftPos.z;
      const ltLen = Math.hypot(ltx, ltz) || 1;
      const leftTrailRightX = -ltz / ltLen;
      const leftTrailRightZ = ltx / ltLen;

      const rtx = dwNext.rightPos.x - dwPrev.rightPos.x;
      const rtz = dwNext.rightPos.z - dwPrev.rightPos.z;
      const rtLen = Math.hypot(rtx, rtz) || 1;
      const rightTrailRightX = -rtz / rtLen;
      const rightTrailRightZ = rtx / rtLen;

      // Blend trail cross-section axis cleanly from river-perpendicular (when inactive) to exact trail-perpendicular (when active)
      const wL = dw.leftShelfWeight;
      const wR = dw.rightShelfWeight;
      const lAxisRawX = rRight.x * (1.0 - wL) + leftTrailRightX * wL;
      const lAxisRawZ = rRight.z * (1.0 - wL) + leftTrailRightZ * wL;
      const lAxisLen = Math.hypot(lAxisRawX, lAxisRawZ) || 1;
      const lRightX = lAxisRawX / lAxisLen;
      const lRightZ = lAxisRawZ / lAxisLen;

      const rAxisRawX = rRight.x * (1.0 - wR) + rightTrailRightX * wR;
      const rAxisRawZ = rRight.z * (1.0 - wR) + rightTrailRightZ * wR;
      const rAxisLen = Math.hypot(rAxisRawX, rAxisRawZ) || 1;
      const rAxisX = rAxisRawX / rAxisLen;
      const rAxisZ = rAxisRawZ / rAxisLen;

      // Active shelf geometry on Left Wall (exact match to trailPos + right2D * d; tight 0.18m outer lip matches physics!)
      const effLeftHW = dw.leftHalfWidth * wL;
      const effLeftFlare = dw.leftExtraOuterWidth * wL;
      const leftPadIn = 1.15 * wL;
      const leftPadOut = 0.18 * wL;
      const leftInnerX = dw.leftPos.x - lRightX * (effLeftHW + leftPadIn);
      const leftInnerZ = dw.leftPos.z - lRightZ * (effLeftHW + leftPadIn);
      const leftOuterX = dw.leftPos.x + lRightX * (effLeftHW + effLeftFlare + leftPadOut);
      const leftOuterZ = dw.leftPos.z + lRightZ * (effLeftHW + effLeftFlare + leftPadOut);

      // Active shelf geometry on Right Wall (river/gorge edge is -rAxis, cliff wall toe is +rAxis!)
      const effRightHW = dw.rightHalfWidth * wR;
      const effRightFlare = dw.rightExtraInnerWidth * wR;
      const rightPadIn = 0.18 * wR;
      const rightPadOut = 1.15 * wR;
      const rightInnerX = dw.rightPos.x - rAxisX * (effRightHW + effRightFlare + rightPadIn);
      const rightInnerZ = dw.rightPos.z - rAxisZ * (effRightHW + effRightFlare + rightPadIn);
      const rightOuterX = dw.rightPos.x + rAxisX * (effRightHW + rightPadOut);
      const rightOuterZ = dw.rightPos.z + rAxisZ * (effRightHW + rightPadOut);

      // River channel & flanking sandy point bars (clamped monotonically inside trail-to-river gap so bars never fold under the low finish trail!)
      const riverLeftX = dw.riverCenter.x - rRight.x * dw.riverHalfWidth;
      const riverLeftZ = dw.riverCenter.z - rRight.z * dw.riverHalfWidth;
      const riverRightX = dw.riverCenter.x + rRight.x * dw.riverHalfWidth;
      const riverRightZ = dw.riverCenter.z + rRight.z * dw.riverHalfWidth;

      const leftOuterDistFromRiver =
        -(leftOuterX - dw.riverCenter.x) * rRight.x - (leftOuterZ - dw.riverCenter.z) * rRight.z;
      const rightInnerDistFromRiver =
        (rightInnerX - dw.riverCenter.x) * rRight.x + (rightInnerZ - dw.riverCenter.z) * rRight.z;
      const rawLeftBarW = 9.5 + Math.max(0, path.noise.noise2D(s * 0.012, 8.2)) * 11.0;
      const rawRightBarW = 10.0 + Math.max(0, path.noise.noise2D(s * 0.011, 29.5)) * 12.0;
      const leftBarWidth = Math.min(
        rawLeftBarW,
        Math.max(1.4, (leftOuterDistFromRiver - dw.riverHalfWidth) * 0.62)
      );
      const rightBarWidth = Math.min(
        rawRightBarW,
        Math.max(1.4, (rightInnerDistFromRiver - dw.riverHalfWidth) * 0.62)
      );
      const leftBarEdgeX = riverLeftX - rRight.x * leftBarWidth;
      const leftBarEdgeZ = riverLeftZ - rRight.z * leftBarWidth;
      const rightBarEdgeX = riverRightX + rRight.x * rightBarWidth;
      const rightBarEdgeZ = riverRightZ + rRight.z * rightBarWidth;

      // Active bridges intersecting this row's s-range (used in writeVert to guarantee unobstructed bridge portals & decks)
      const rowBridgeGuards: {
        posX: number;
        posZ: number;
        rightX: number;
        rightZ: number;
        deckY: number;
        deckHW: number;
        spanMask: number;
        protectParallelTrail: boolean;
      }[] = [];
      for (const br of path.bridges) {
        if (s >= br.sStart - 4 && s <= br.sEnd + 4) {
          const uBr = (s - br.sStart) / Math.max(1, br.sEnd - br.sStart);
          const spanMask = smoothstep(0.01, 0.08, uBr) * (1.0 - smoothstep(0.92, 0.99, uBr));
          if (spanMask > 0.005) {
            const bps = path.samplePath(Math.max(0, Math.min(path.totalLength, s)), br.branch);
            // Protect parallel branch's active trail at the two Y-fork/merge shared walls (Bridge 0 start & Bridge 1 end)
            const protectParallelTrail = (br.id === 0 && uBr < 0.45) || (br.id === 1 && uBr > 0.55);
            rowBridgeGuards.push({
              posX: bps.trailPos.x,
              posZ: bps.trailPos.z,
              rightX: bps.right2D.x,
              rightZ: bps.right2D.z,
              deckY: bps.ledgeY,
              deckHW: br.deckHalfWidth,
              spanMask,
              protectParallelTrail,
            });
          }
        }
      }

      // Tributary side-canyon alcoves & talus cone tops on BOTH walls (scaled by biome architecture!)
      const leftSideDrain = Math.max(0, path.noise.fbm2D(s * 0.0036, 61.7, 3) + 0.06);
      const leftSideCut = Math.pow(leftSideDrain, 1.45) * (95.0 + (1.0 - wL) * 125.0) * effTheme.sideCanyonScale;
      const leftTalusTop = Math.max(0.28, Math.min(0.58, 0.38 + leftSideDrain * 0.22));

      const rightSideDrain = Math.max(0, path.noise.fbm2D(s * 0.0034, 17.3, 3) + 0.08);
      const rightSideCut = Math.pow(rightSideDrain, 1.45) * (105.0 + (1.0 - wR) * 135.0) * effTheme.sideCanyonScale;
      const rightTalusTop = Math.max(0.28, Math.min(0.60, 0.40 + rightSideDrain * 0.24));

      const upperSpanScale = 0.72 + 0.28 * effTheme.canyonWidthScale;
      const totalLeftWallH = Math.max(38, leftRimY - dw.leftY);
      const leftHeroTopH = Math.min(totalLeftWallH * 0.78, 38.0);
      const heroBaseRetreat = 12.5 * (0.82 + 0.18 * effTheme.canyonWidthScale);
      const leftUpperSpan = Math.max(38, (totalLeftWallH - leftHeroTopH) * 0.38 * upperSpanScale) + leftSideCut;

      const totalRightWallH = Math.max(38, rightRimY - dw.rightY);
      const rightHeroTopH = Math.min(totalRightWallH * 0.78, 38.0);
      const rightUpperSpan = Math.max(40, (totalRightWallH - rightHeroTopH) * 0.40 * upperSpanScale) + rightSideCut;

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
        // Guarantee no cliff wall, overhang, or dead-end abutment lip ever pokes into or across a bridge span!
        if (rowBridgeGuards.length > 0) {
          for (let g = 0; g < rowBridgeGuards.length; g++) {
            const bg = rowBridgeGuards[g];
            if (bg.protectParallelTrail && tMask >= 0.25) continue;
            const dx = wx - bg.posX;
            const dz = wz - bg.posZ;
            const lat = dx * bg.rightX + dz * bg.rightZ;
            const absLat = Math.abs(lat);
            const clearHW = bg.deckHW + 3.2 * bg.spanMask;
            if (absLat < clearHW && wy > bg.deckY - 1.8) {
              if (tMask < 0.25 && wy > bg.deckY + 1.1) {
                const pushSign = lat >= 0 ? 1 : -1;
                const pushAmt = (clearHW - absLat) * bg.spanMask;
                wx += bg.rightX * pushSign * pushAmt;
                wz += bg.rightZ * pushSign * pushAmt;
              } else if (absLat < bg.deckHW + 1.4) {
                const maxUnderY = bg.deckY - 0.35 - bg.spanMask * 2.6;
                if (wy > maxUnderY) wy = maxUnderY;
              }
            }
          }
        }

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
      const inactiveR = 1.0 - wR;
      const approxDropSpanL = Math.hypot(leftBarEdgeX - leftOuterX, leftBarEdgeZ - leftOuterZ);
      const approxDropHL = Math.max(40, dw.leftY - dw.riverY);
      const approxDropSpanR = Math.hypot(rightInnerX - rightBarEdgeX, rightInnerZ - rightBarEdgeZ);
      const approxDropHR = Math.max(40, dw.rightY - dw.riverY);

      // Match inactive trail-band slope tightly to local drop-wall angle so inactive cliffs have ZERO diagonal bevel crease!
      const localDropSlopeL = Math.max(0.06, Math.min(0.28, (approxDropSpanL / approxDropHL) * 0.52));
      const localDropSlopeR = Math.max(0.06, Math.min(0.28, (approxDropSpanR / approxDropHR) * 0.52));
      const bandHalfYL = 4.0 * inactiveL;
      const bandHalfXL = bandHalfYL * localDropSlopeL;
      const bandHalfYR = 4.0 * inactiveR;
      const bandHalfXR = bandHalfYR * localDropSlopeR;

      // Continuous vertical cliff-face retreat on hero zone (blends smoothly from steep inner-gorge wall when inactive)
      const effHeroRetreatL = heroBaseRetreat * (0.42 + 0.58 * wL) + localDropSlopeL * leftHeroTopH * 0.58 * inactiveL;
      const effHeroRetreatR = heroBaseRetreat * (0.42 + 0.58 * wR) + localDropSlopeR * rightHeroTopH * 0.58 * inactiveR;

      // Sculpted lower-gorge inner canyon architecture: stepped geological terraces (Bright Angel bench,
      // Muav limestone cliff, Tapeats sandstone ledge, Vishnu Schist gorge) + bold angular bastions + deep V-ravines!
      const evalLowerGorgeDisplacement = (
        hNorm: number,
        wy: number,
        approxX: number,
        approxZ: number,
        dropSpan: number,
        dropH: number,
        talusTop: number,
        activeWeight: number,
        seedOff: number
      ): { horizFrac: number; reliefTowardWall: number; benchTalus: number } => {
        const st = computeStrataCoord(approxX, wy, approxZ);
        const stBot = computeStrataCoord(approxX, dw.riverY + 0.5, approxZ);
        const stTop = computeStrataCoord(approxX, dw.riverY + 0.5 + dropH, approxZ);
        const rBot = strataCol.sampleFormationRetreat(stBot);
        const rTop = strataCol.sampleFormationRetreat(stTop);
        const rCur = strataCol.sampleFormationRetreat(st);
        const lithoFrac = Math.max(0, Math.min(1, (rCur - rBot) / Math.max(0.06, rTop - rBot)));

        const baseProf = strataCol.canyonCliffAndTalusProfile(
          hNorm,
          path.noise.noise2D(s * 0.017 + seedOff, hNorm * 3.0),
          talusTop,
          st
        );
        // Couple real geological terrace steps strongly across the entire drop (not just upper half!)
        const horizFrac = baseProf * 0.42 + lithoFrac * 0.58;

        // Envelope: cleanly zero at river bar (hNorm->0) and smoothly blended at top so zero 1-ring bevel shelf forms
        const botEnv = smoothstep(0.0, 0.13, hNorm);
        const topStart = 0.66 + activeWeight * 0.12;
        const topCut = 1.0 - smoothstep(topStart, 0.975, hNorm);
        const depthScale = Math.min(1.0, Math.max(0.18, dropH / 220.0));
        const env = botEnv * topCut * depthScale;

        // 1. Broad side-canyon amphitheater alcoves & bold jutting triangular rock bastions
        const tierBand = Math.floor(st * 7.5);
        const macroAlcoveRaw = path.noise.fbm2D(s * 0.0085 + seedOff * 1.7, hNorm * 1.35 + seedOff, 3);
        const alcoveCarve = Math.max(0, macroAlcoveRaw + 0.12) * 26.0; // recesses BACK into wall -> deep shadowed bays
        const spurRaw = path.noise.fbm2D(s * 0.018 + tierBand * 4.3 + seedOff, hNorm * 2.1 + 2.7, 2);
        const angularProw = angularButtress(spurRaw); // [-1..1] quantized sandstone prows & recessed slots

        // 2. Sharp vertical V-cut erosional gullies / waterfall chimneys breaking up horizontal monotony
        const vGully1 = 1.0 - Math.abs(path.noise.noise2D(s * 0.042 + seedOff * 3.1, hNorm * 0.55 + 1.4)) * 2.0;
        const vGully2 = 1.0 - Math.abs(path.noise.noise2D(s * 0.095 + seedOff * 5.7, hNorm * 0.85 + 6.2)) * 2.0;
        const chimneyNotch = Math.max(0, vGully1) * 11.5 + Math.max(0, vGully2) * 5.2;

        // 3. Protruding mid-gorge stepped sandstone ledges & Vishnu Schist inner-gorge ribs
        const cragRib = (path.noise.ridgeNoise2D(s * 0.036 + seedOff, st * 5.5 + 2.1) - 0.48) * 14.0;
        const tontoShelf =
          smoothstep(0.16, 0.22, st) * (1.0 - smoothstep(0.28, 0.34, st)) * 9.5; // Bright Angel stepped terrace

        // Positive reliefTowardWall recesses INTO the cliffside (safe everywhere); negative juts OUTWARD toward gorge
        const rawTowardWall = alcoveCarve + chimneyNotch - angularProw * 16.5 - cragRib - tontoShelf * 0.45;
        // Clamp outward jut strictly inside river clearance while allowing bold deep recesses into the cliff!
        const maxOutwardJut = Math.min(18.0, dropSpan * horizFrac * 0.62);
        const reliefTowardWall = Math.max(-maxOutwardJut, Math.min(36.0, rawTowardWall * env));

        // Talus & scree accumulate on the lower apron AND on soft shale terraces (Bright Angel / Supai benches)
        const baseTalus = (1.0 - smoothstep(talusTop - 0.08, talusTop + 0.08, hNorm)) * (dropH > 85 ? 0.88 : 0.42);
        const shaleBench = smoothstep(0.16, 0.21, st) * (1.0 - smoothstep(0.27, 0.32, st)) * 0.72;
        const benchTalus = Math.max(baseTalus, shaleBench);

        return { horizFrac, reliefTowardWall, benchTalus };
      };

      // --- 1. LEFT DESERT PLATEAU RIM ---
      for (let i = 0; i < leftPlateauCols; i++) {
        const distOut = bandHalfXL + effHeroRetreatL + leftUpperSpan + plateauSteps[i];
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
        const approxX = leftInnerX - rRight.x * (bandHalfXL + effHeroRetreatL + u * leftUpperSpan);
        const approxZ = leftInnerZ - rRight.z * (bandHalfXL + effHeroRetreatL + u * leftUpperSpan);
        const st = computeStrataCoord(approxX, wy, approxZ);
        // Upper wall above the hero cliff sits on bedrock benches (no mid-wall talus cone smeared on top of a cliff!)
        const upperTalusTop = inactiveL * leftTalusTop * 0.55;
        const stepped = strataCol.canyonCliffAndTalusProfile(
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
            effHeroRetreatL * 0.75,
            effHeroRetreatL + stepped * leftUpperSpan + spurs - joinSlab
          );
        const wx = leftInnerX - rRight.x * distFromToe;
        const wz = leftInnerZ - rRight.z * distFromToe;
        const talus = inactiveL * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42;
        writeVert(wx, wy, wz, -1.2, 0.0, talus);
      }

      // --- 3. LEFT HERO 3D-DISPLACED SANDSTONE CLIFF (0..38m above Left Shelf) ---
      // Smoothly transition outward direction from lRight (trail-perpendicular at toe) to rRight (river-perpendicular at 38m)
      // so the hero cliff NEVER swings across sharp trail bends or Strata Drops!
      for (let i = 0; i < leftHeroCols; i++) {
        const u = 1.0 - i / leftHeroCols;
        const hAbove = bandHalfYL + u * (leftHeroTopH - bandHalfYL);
        const baseStep = Math.pow(u, 1.0 + 0.12 * wL) * effHeroRetreatL;
        const slab = heroCliffSlabDisplacement(s, hAbove, path, 0);
        const inactiveSmooth = wL + inactiveL * smoothstep(0.06, 0.32, u);
        const headClear = wL > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
        const safeProtrude = Math.min(
          baseStep * (0.50 + 0.32 * headClear),
          Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wL) * inactiveSmooth * (0.20 + 0.80 * headClear))
        );
        const distLeft = bandHalfXL + Math.max(0.65 * wL + 0.08 * inactiveL, baseStep - safeProtrude);
        const dirBlend = smoothstep(0.15, 1.0, u);
        const dirX = lRightX * (1.0 - dirBlend) + rRight.x * dirBlend;
        const dirZ = lRightZ * (1.0 - dirBlend) + rRight.z * dirBlend;
        const dirL = Math.hypot(dirX, dirZ) || 1;
        const wx = leftInnerX - (dirX / dirL) * distLeft;
        const wz = leftInnerZ - (dirZ / dirL) * distLeft;
        const wy = dw.leftY + hAbove + slab.yJitter * (0.4 + 0.6 * wL) * inactiveSmooth;
        const skirtSand = wL * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, -1.1, skirtSand, 0.0);
      }

      // --- 4. LEFT TRAIL LEDGE SHELF (aligned 1:1 with trailRight2D when active; seamless cliff when inactive) ---
      for (let i = 0; i < leftTrailCols; i++) {
        const frac = i / (leftTrailCols - 1);
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXL;
        const slopeOffY = (0.5 - frac) * 2.0 * bandHalfYL;
        const wx = leftInnerX + (leftOuterX - leftInnerX) * frac + lRightX * slopeOffX;
        const wz = leftInnerZ + (leftOuterZ - leftInnerZ) * frac + lRightZ * slopeOffX;
        const innerBerm = latNorm < -0.78 ? Math.pow((-latNorm - 0.78) / 0.22, 1.6) * 0.34 * wL : 0.0;
        const outerLipCrag =
          i === leftTrailCols - 1
            ? path.noise.noise2D(s * 0.38, 12.4) * 0.16 * wL
            : path.noise.noise2D(s * 0.32, frac * 3.0) * 0.03 * wL;
        const wy = dw.leftY + innerBerm + outerLipCrag + slopeOffY;
        writeVert(wx, wy, wz, latNorm, wL, 0.0);
      }

      // --- 5. LEFT OUTER CLIFF DROP + SCULPTED INNER GORGE BUTTRESSES & RAVINES + RIVER POINT BAR ---
      const leftDropTopY = dw.leftY - bandHalfYL;
      const leftDropStartX = leftOuterX + lRightX * bandHalfXL;
      const leftDropStartZ = leftOuterZ + lRightZ * bandHalfXL;
      const leftDropH = Math.max(0.5, leftDropTopY - (dw.riverY + 0.35));
      const leftDropSpan = Math.hypot(leftBarEdgeX - leftDropStartX, leftBarEdgeZ - leftDropStartZ);
      for (let i = 0; i < leftDropCols; i++) {
        if (i >= leftDropCols - 2) {
          const barU = i === leftDropCols - 2 ? 0.48 : 1.0;
          const wx = leftBarEdgeX + (riverLeftX - leftBarEdgeX) * barU;
          const wz = leftBarEdgeZ + (riverLeftZ - leftBarEdgeZ) * barU;
          const wy = dw.riverY + (barU === 1.0 ? -0.32 : 0.20);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          const wallFrac = (i + 1) / (leftDropCols - 2);
          const hNorm = 1.0 - wallFrac;
          const wy = dw.riverY + 0.45 + hNorm * leftDropH;
          const approxX = leftDropStartX + (leftBarEdgeX - leftDropStartX) * wallFrac;
          const approxZ = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * wallFrac;
          const lg = evalLowerGorgeDisplacement(
            hNorm,
            wy,
            approxX,
            approxZ,
            leftDropSpan,
            leftDropH,
            leftTalusTop,
            wL,
            7.3
          );
          const horizProg = 1.0 - lg.horizFrac;
          // On Left wall, moving into the cliff wall is -rRight!
          const wx = leftDropStartX + (leftBarEdgeX - leftDropStartX) * horizProg - rRight.x * lg.reliefTowardWall;
          const wz = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * horizProg - rRight.z * lg.reliefTowardWall;
          const toeSand = hNorm < 0.10 ? (1.0 - hNorm / 0.10) * 0.55 : 0.0;
          const nearWater = wy - dw.riverY < 2.8;
          writeVert(
            wx,
            wy,
            wz,
            toeSand > 0.05 || nearWater ? 2.0 + Math.max(0, wy - dw.riverY) : 1.2,
            toeSand,
            lg.benchTalus
          );
        }
      }

      // --- 6. RIVER CHANNEL BED (gradual sloping cobble/sand bed visible through shallow transparent water!) ---
      const bedInset = Math.min(3.4, dw.riverHalfWidth * 0.24);
      const bedLeftX = riverLeftX + rRight.x * bedInset;
      const bedLeftZ = riverLeftZ + rRight.z * bedInset;
      const bedRightX = riverRightX - rRight.x * bedInset;
      const bedRightZ = riverRightZ - rRight.z * bedInset;
      for (let i = 0; i < riverCols; i++) {
        const frac = i / (riverCols - 1);
        const wx = bedLeftX + (bedRightX - bedLeftX) * frac;
        const wz = bedLeftZ + (bedRightZ - bedLeftZ) * frac;
        const wy = dw.riverY - 1.80 - Math.sin(frac * Math.PI) * 1.85;
        writeVert(wx, wy, wz, 2.0, 0.88, 0.45);
      }

      // --- 7. RIGHT RIVER POINT BAR + SCULPTED INNER GORGE BUTTRESSES & RAVINES + OUTER CLIFF DROP ---
      const rightDropTopY = dw.rightY - bandHalfYR;
      const rightDropEndX = rightInnerX - rAxisX * bandHalfXR;
      const rightDropEndZ = rightInnerZ - rAxisZ * bandHalfXR;
      const rightDropH = Math.max(0.5, rightDropTopY - (dw.riverY + 0.35));
      const rightDropSpan = Math.hypot(rightDropEndX - rightBarEdgeX, rightDropEndZ - rightBarEdgeZ);
      for (let i = 0; i < rightDropCols; i++) {
        if (i < 2) {
          // Right river point bar (i=0 shallow submerged shelf -> i=1 wet shore bar)
          const barU = i === 0 ? 0.0 : 0.52;
          const wx = riverRightX + (rightBarEdgeX - riverRightX) * barU;
          const wz = riverRightZ + (rightBarEdgeZ - riverRightZ) * barU;
          const wy = dw.riverY + (i === 0 ? -0.32 : 0.22);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          // Ascend from rightBarEdge up to rightDropEnd (gorge lip of Right Wall shelf)
          const slopeSteps = rightDropCols - 2;
          const hNorm = (i - 1) / (slopeSteps + 0.05);
          const wy = dw.riverY + 0.45 + hNorm * rightDropH;
          const approxX = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * hNorm;
          const approxZ = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * hNorm;
          const lg = evalLowerGorgeDisplacement(
            hNorm,
            wy,
            approxX,
            approxZ,
            rightDropSpan,
            rightDropH,
            rightTalusTop,
            wR,
            23.9
          );
          // On Right wall, moving into the cliff wall is +rRight!
          const wx = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * lg.horizFrac + rRight.x * lg.reliefTowardWall;
          const wz = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * lg.horizFrac + rRight.z * lg.reliefTowardWall;
          const toeSand = hNorm < 0.10 ? (1.0 - hNorm / 0.10) * 0.55 : 0.0;
          const nearWater = wy - dw.riverY < 2.8;
          writeVert(
            wx,
            wy,
            wz,
            toeSand > 0.05 || nearWater ? 2.0 + Math.max(0, wy - dw.riverY) : -1.2,
            toeSand,
            lg.benchTalus
          );
        }
      }

      // --- 8. RIGHT TRAIL LEDGE SHELF (aligned 1:1 with trailRight2D when active; seamless cliff when inactive) ---
      for (let i = 0; i < rightTrailCols; i++) {
        const frac = i / (rightTrailCols - 1);
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXR;
        const slopeOffY = (frac - 0.5) * 2.0 * bandHalfYR;
        const wx = rightInnerX + (rightOuterX - rightInnerX) * frac + rAxisX * slopeOffX;
        const wz = rightInnerZ + (rightOuterZ - rightInnerZ) * frac + rAxisZ * slopeOffX;
        // On the Right Wall, the cliff toe is at latNorm -> +1.0, and gorge lip is at latNorm -> -1.0!
        const wallBerm = latNorm > 0.78 ? Math.pow((latNorm - 0.78) / 0.22, 1.6) * 0.34 * wR : 0.0;
        const gorgeLipCrag =
          i === 0
            ? path.noise.noise2D(s * 0.38, 41.7) * 0.16 * wR
            : path.noise.noise2D(s * 0.32, frac * 3.0 + 9.0) * 0.03 * wR;
        const wy = dw.rightY + wallBerm + gorgeLipCrag + slopeOffY;
        writeVert(wx, wy, wz, latNorm, wR, 0.0);
      }

      // --- 9. RIGHT HERO 3D-DISPLACED SANDSTONE CLIFF (0..38m above Right Shelf) ---
      for (let i = 0; i < rightHeroCols; i++) {
        const u = (i + 1) / rightHeroCols;
        const hAbove = bandHalfYR + u * (rightHeroTopH - bandHalfYR);
        const baseStep = Math.pow(u, 1.0 + 0.12 * wR) * effHeroRetreatR;
        const slab = heroCliffSlabDisplacement(s, hAbove, path, 1);
        const inactiveSmooth = wR + inactiveR * smoothstep(0.06, 0.32, u);
        const headClear = wR > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
        const safeProtrude = Math.min(
          baseStep * (0.50 + 0.32 * headClear),
          Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wR) * inactiveSmooth * (0.20 + 0.80 * headClear))
        );
        const distRight = bandHalfXR + Math.max(0.65 * wR + 0.08 * inactiveR, baseStep - safeProtrude);
        const dirBlend = smoothstep(0.15, 1.0, u);
        const dirX = rAxisX * (1.0 - dirBlend) + rRight.x * dirBlend;
        const dirZ = rAxisZ * (1.0 - dirBlend) + rRight.z * dirBlend;
        const dirL = Math.hypot(dirX, dirZ) || 1;
        const wx = rightOuterX + (dirX / dirL) * distRight;
        const wz = rightOuterZ + (dirZ / dirL) * distRight;
        const wy = dw.rightY + hAbove + slab.yJitter * (0.4 + 0.6 * wR) * inactiveSmooth;
        const skirtSand = wR * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, 1.1, skirtSand, 0.0);
      }

      // --- 10. RIGHT UPPER GEOLOGY-COUPLED CLIFFS & SIDE-CANYON AMPHITHEATERS ---
      for (let i = 0; i < rightUpperCols; i++) {
        const rawU = (i + 1) / rightUpperCols;
        const u = Math.pow(rawU, 1.22);
        const wy = dw.rightY + rightHeroTopH + u * (totalRightWallH - rightHeroTopH);
        const approxX = rightOuterX + rRight.x * (bandHalfXR + effHeroRetreatR + u * rightUpperSpan);
        const approxZ = rightOuterZ + rRight.z * (bandHalfXR + effHeroRetreatR + u * rightUpperSpan);
        const st = computeStrataCoord(approxX, wy, approxZ);
        const upperTalusTop = inactiveR * rightTalusTop * 0.55;
        const stepped = strataCol.canyonCliffAndTalusProfile(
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
            effHeroRetreatR * 0.75,
            effHeroRetreatR + stepped * rightUpperSpan + tierSpurs - joinSlab
          );
        const wx = rightOuterX + rRight.x * distOut;
        const wz = rightOuterZ + rRight.z * distOut;
        const talus = inactiveR * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42;
        writeVert(wx, wy, wz, 1.2, 0.0, talus);
      }

      // --- 11. RIGHT DESERT PLATEAU RIM ---
      for (let i = 0; i < rightPlateauCols; i++) {
        const pStep = plateauSteps[rightPlateauCols - 1 - i];
        const distOut = bandHalfXR + effHeroRetreatR + rightUpperSpan + pStep;
        const wx = rightOuterX + rRight.x * distOut;
        const wz = rightOuterZ + rRight.z * distOut;
        const relief = path.noise.fbm2D(wx * 0.005, wz * 0.005, 3) * 16.0;
        const wy = rightRimY + relief * ((i + 1) / rightPlateauCols);
        writeVert(wx, wy, wz, 1.2, 0.0, 0.0);
      }

      // Record exact 13-point riverbed & shoreline elevation cross-section for accurate water depth feathering
      if (r >= 1 && r <= numRows) {
        const prevS = riverProfiles.length > 0 ? riverProfiles[riverProfiles.length - 1].s : -1e9;
        if (s > prevS + 0.25) {
          const pts: { d: number; y: number }[] = [];
          const rowBase = r * totalCols;
          for (let k = 0; k < riverProfileColCount; k++) {
            const vIdx = (rowBase + riverProfileColStart + k) * 3;
            const vx = positions[vIdx];
            const vy = positions[vIdx + 1];
            const vz = positions[vIdx + 2];
            const signedD = (vx - dw.riverCenter.x) * rRight.x + (vz - dw.riverCenter.z) * rRight.z;
            pts.push({ d: signedD, y: vy });
          }
          pts.sort((a, b) => a.d - b.d);
          riverProfiles.push({ s, pts });
        }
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
  const sampleMacroLighting = bakeMacroCanyonShadows(pendingChunks, uniforms.uSunDir.value);

  const terrainColliders: TerrainChunkColliderData[] = [];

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

    const trimmedPos = trim(pc.positions, 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(trimmedPos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(trim(extNormals, 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(trim(pc.uvs, 2), 2));
    geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trim(pc.trailInfos, 2), 2));
    geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(trim(pc.geoMetas, 3), 3));
    geo.setIndex(indices);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, rockMaterial);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
    chunks.push({ sStart: pc.sStart, sEnd: pc.sEnd, mesh });
    terrainColliders.push({
      sStart: pc.sStart,
      sEnd: pc.sEnd,
      numRows: pc.numRows,
      totalCols,
      positions: trimmedPos,
    });
  }

  const bridges = buildCanyonBridges(path, rockMaterial, uniforms);
  group.add(bridges.group);

  const solidStructures: SolidStructureColliderData[] = [...bridges.solidObjects];
  const prevStructCount = solidStructures.length;
  buildKickerMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables);
  buildDropLipMeshes(path, rockMaterial, uniforms, group, solidStructures, disposables);
  buildStartAndFinishLandmarks(path, uniforms, group, solidStructures, disposables);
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
          const relY = sampleBedYFromProfile(lastProf.pts, signedDistFromCenter) - path.samplePath(path.totalLength).riverY;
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
        const visible = chunk.sEnd >= playerS - 180 && chunk.sStart <= playerS + 1280;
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

function bakeMacroCanyonShadows(
  chunks: { positions: Float32Array; geoMetas: Float32Array }[],
  sunDir: THREE.Vector3
): (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number } {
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
  let maxDemY = -9999;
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
        if (pass === 1 && m > maxDemY) maxDemY = m;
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
  const invMarchDenom = marchDists.map((t) => 1.0 / (3.4 + t * 0.036));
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
  const invAoRadii = [1 / 34, 1 / 82, 1 / 160];

  const evalLighting = (wx: number, wy: number, wz: number) => {
    let shadowDeficit = 0.0;
    for (let m = 0; m < 18; m++) {
      const t = marchDists[m];
      const rayY = wy + sy * t;
      // Once the sun ray climbs past the highest DEM elevation in the canyon, no further step can occlude
      if (rayY + 1.4 >= maxDemY) break;
      const demY = sampleDem(wx + sx * t, wz + sz * t);
      if (demY > rayY + 1.4) {
        const occ = (demY - rayY - 1.4) * invMarchDenom[m];
        if (occ > shadowDeficit) {
          if (occ >= 0.88) {
            shadowDeficit = 0.88;
            break;
          }
          shadowDeficit = occ;
        }
      }
    }

    // Horizon-angle sky-view occlusion: monotonic maxSlope avoids 24 inner-loop Math.hypot calls per vertex!
    let sinHorizonSum = 0;
    const minH = wy + 1.0;
    if (minH < maxDemY) {
      for (let a = 0; a < 8; a++) {
        const dx = azDirs[a][0];
        const dz = azDirs[a][1];
        let maxSlope = 0;
        for (let rIdx = 0; rIdx < 3; rIdx++) {
          const rad = aoRadii[rIdx];
          const h = sampleDem(wx + dx * rad, wz + dz * rad);
          if (h > minH) {
            const slope = (h - wy) * invAoRadii[rIdx];
            if (slope > maxSlope) maxSlope = slope;
          }
        }
        if (maxSlope > 0) {
          sinHorizonSum += maxSlope / Math.sqrt(1.0 + maxSlope * maxSlope);
        }
      }
    }
    const skyDeficit = Math.min(0.60, (sinHorizonSum * 0.125) * 0.76);
    return { shadowDeficit, skyDeficit };
  };

  for (const ch of chunks) {
    const pos = ch.positions;
    const meta = ch.geoMetas;
    const vertCount = pos.length / 3;
    for (let v = 0; v < vertCount; v++) {
      const lit = evalLighting(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      meta[v * 3 + 1] = lit.shadowDeficit;
      meta[v * 3 + 2] = lit.skyDeficit;
    }
  }

  return evalLighting;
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
  group: THREE.Group,
  solidStructures: SolidStructureColliderData[],
  disposables: { dispose: () => void }[]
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
  const postGeo = new THREE.CylinderGeometry(0.24, 0.32, 7.6, 8);
  disposables.push(timberMat, bannerMat, goldMat, postGeo);

  const placeArch = (s: number, isFinish: boolean) => {
    const ps = path.samplePath(s, 'main');
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    // Keep both timber posts cleanly outside the full rideable trail width (with deeper footing into the ledge rim)
    const span = Math.max(isFinish ? 14.0 : 11.4, ps.halfWidth * 2.0 + 0.85);
    const archGroup = new THREE.Group();
    archGroup.position.set(ps.trailPos.x, ps.ledgeY, ps.trailPos.z);
    archGroup.rotation.y = yaw;

    const postL = new THREE.Mesh(postGeo, timberMat);
    postL.position.set(-span * 0.5, 2.3, 0);
    postL.castShadow = true;
    const postR = new THREE.Mesh(postGeo, timberMat);
    postR.position.set(span * 0.5, 2.3, 0);
    postR.castShadow = true;

    const beamGeo = new THREE.BoxGeometry(span + 1.4, 0.45, 0.45);
    const bannerGeo = new THREE.BoxGeometry(span * 0.84, 1.05, 0.16);
    disposables.push(beamGeo, bannerGeo);

    const crossBeam = new THREE.Mesh(beamGeo, timberMat);
    crossBeam.position.set(0, 5.8, 0);
    crossBeam.castShadow = true;

    const banner = new THREE.Mesh(bannerGeo, isFinish ? goldMat : bannerMat);
    banner.position.set(0, 5.0, 0);

    archGroup.add(postL, postR, crossBeam, banner);
    group.add(archGroup);
    solidStructures.push({ sStart: s - 6, sEnd: s + 6, object: archGroup });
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
  // clear of every playable point on both main & alt branches for ANY canyon seed!
  const enforceCorridorClearance = (wx: number, wz: number, clusterMaxR: number): [number, number] => {
    const minClear = clusterMaxR + 360;
    let cx = wx;
    let cz = wz;
    for (let iter = 0; iter < 4; iter++) {
      let worstDist = Infinity;
      let nearX = 0;
      let nearZ = 0;
      for (let s = 0; s <= path.totalLength; s += 25) {
        const dw = path.sampleDualWall(s);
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
  group.add(rimMesh);
}
