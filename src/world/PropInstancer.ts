import * as THREE from 'three';
import { CanyonPath, PathBranch } from './CanyonPath';
import { SeededRandom } from '../core/SeededRandom';
import {
  applyCanyonAerialHaze,
  applyCanyonFoliageShader,
  CanyonShaderUniforms,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';

export interface PropInstancerRig {
  group: THREE.Group;
  updateVisibility: (playerS: number) => void;
  dispose: () => void;
}

function createSandstoneBlockGeometry(variantSeed: number, detail = 2): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const rng = new SeededRandom(`rock-${variantSeed}`);

  const planes: { nx: number; ny: number; nz: number; dist: number }[] = [];
  for (let i = 0; i < 9; i++) {
    const theta = rng.range(0, Math.PI * 2);
    const y = rng.range(-0.65, 0.65);
    const r = Math.sqrt(Math.max(0.01, 1 - y * y));
    planes.push({
      nx: Math.cos(theta) * r,
      ny: y,
      nz: Math.sin(theta) * r,
      dist: rng.range(0.58, 0.86),
    });
  }

  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));

    for (const p of planes) {
      const d = v.x * p.nx + v.y * p.ny + v.z * p.nz;
      if (d > p.dist) {
        const excess = d - p.dist;
        v.x -= p.nx * excess * 0.92;
        v.y -= p.ny * excess * 0.92;
        v.z -= p.nz * excess * 0.92;
      }
    }

    const shelfRaw = (v.y + 1.0) * 1.8 + variantSeed * 0.35;
    const shelfIdx = Math.floor(shelfRaw);
    const shelfFrac = shelfRaw - shelfIdx;
    const stepLedge = shelfFrac > 0.22 && shelfFrac < 0.86 ? 1.12 : 0.86;
    const flatTop = v.y > 0.52 ? 0.52 + (v.y - 0.52) * 0.25 : v.y;

    v.x *= 1.24 * stepLedge;
    v.z *= 1.14 * stepLedge;
    v.y = flatTop * 0.68;

    pos.setXYZ(i, v.x, v.y, v.z);
  }

  geo.computeVertexNormals();
  return geo;
}

function createBunchgrassGeometry(): THREE.BufferGeometry {
  const bladeCount = 12;
  const segsPerBlade = 3;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const rng = new SeededRandom('desert-bunchgrass');

  const rootCol = new THREE.Color(0x362e18);
  const midCol = new THREE.Color(0x887a45);
  const tipCol = new THREE.Color(0xd6bf82);
  const tmpCol = new THREE.Color();

  let vertOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const az = (b / bladeCount) * Math.PI * 2 + rng.range(-0.24, 0.24);
    const lean = rng.range(0.26, 0.78);
    const height = rng.range(0.45, 0.88);
    const baseW = rng.range(0.032, 0.050);
    const baseR = rng.range(0.04, 0.16);

    const cosA = Math.cos(az);
    const sinA = Math.sin(az);
    const sideX = -sinA;
    const sideZ = cosA;

    for (let s = 0; s <= segsPerBlade; s++) {
      const t = s / segsPerBlade;
      const arch = Math.pow(t, 1.45) * lean * height;
      const cx = cosA * (baseR + arch);
      const cz = sinA * (baseR + arch);
      const cy = height * (t - 0.18 * t * t);
      const halfW = baseW * (1.0 - t * 0.90);

      positions.push(
        cx - sideX * halfW,
        cy,
        cz - sideZ * halfW,
        cx + sideX * halfW,
        cy,
        cz + sideZ * halfW
      );

      if (t < 0.45) tmpCol.copy(rootCol).lerp(midCol, t / 0.45);
      else tmpCol.copy(midCol).lerp(tipCol, (t - 0.45) / 0.55);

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

function createAgaveGeometry(): THREE.BufferGeometry {
  const bladeCount = 13;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const coreCol = new THREE.Color(0x283823);
  const tipCol = new THREE.Color(0x5c7952);

  let vertOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const ring = b < 5 ? 0 : 1;
    const ringFrac = ring === 0 ? b / 5 : (b - 5) / 8;
    const az = ringFrac * Math.PI * 2 + ring * 0.35;
    const tilt = ring === 0 ? 0.36 : 0.88;
    const len = ring === 0 ? 0.56 : 0.74;
    const w = 0.086;

    const dirX = Math.cos(az) * Math.sin(tilt);
    const dirY = Math.cos(tilt);
    const dirZ = Math.sin(az) * Math.sin(tilt);
    const sideX = -Math.sin(az);
    const sideZ = Math.cos(az);

    const midX = dirX * len * 0.52;
    const midY = dirY * len * 0.52 + 0.04;
    const midZ = dirZ * len * 0.52;
    const tipX = dirX * len;
    const tipY = dirY * len;
    const tipZ = dirZ * len;

    positions.push(
      -sideX * w,
      0.02,
      -sideZ * w,
      sideX * w,
      0.02,
      sideZ * w,
      midX - sideX * w * 0.72,
      midY,
      midZ - sideZ * w * 0.72,
      midX + sideX * w * 0.72,
      midY,
      midZ + sideZ * w * 0.72,
      tipX,
      tipY,
      tipZ
    );

    colors.push(
      coreCol.r,
      coreCol.g,
      coreCol.b,
      coreCol.r,
      coreCol.g,
      coreCol.b,
      tipCol.r,
      tipCol.g,
      tipCol.b,
      tipCol.r,
      tipCol.g,
      tipCol.b,
      tipCol.r * 1.08,
      tipCol.g * 1.08,
      tipCol.b * 1.08
    );

    const o = vertOffset;
    indices.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
    vertOffset += 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Multi-lobe gnarled desert blackbrush / dwarf pinyon-juniper shrub with woody trunk base
 * and irregular olive-sage canopy tufts (replaces low-poly icosahedron gems & bridges close-up
 * scrub seamlessly into the terrain shader's distant shrub speckles).
 */
function createDesertJuniperGeometry(): THREE.BufferGeometry {
  const rng = new SeededRandom('juniper-scrub-v2');
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const appendPart = (
    partGeo: THREE.BufferGeometry,
    ox: number,
    oy: number,
    oz: number,
    sx: number,
    sy: number,
    sz: number,
    colLow: THREE.Color,
    colHigh: THREE.Color,
    jitterAmp: number
  ) => {
    const baseVert = positions.length / 3;
    const p = partGeo.attributes.position as THREE.BufferAttribute;
    const tmp = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i);
      let y = p.getY(i);
      let z = p.getZ(i);
      const j = 1.0 + (Math.sin(x * 7.3 + y * 5.1 + z * 6.7 + ox * 13.0) * 0.5 + rng.range(-0.5, 0.5)) * jitterAmp;
      x = x * sx * j + ox;
      y = y * sy * j + oy;
      z = z * sz * j + oz;
      positions.push(x, y, z);

      const hFrac = Math.max(0, Math.min(1, y / 1.15));
      tmp.copy(colLow).lerp(colHigh, hFrac);
      colors.push(tmp.r, tmp.g, tmp.b);
    }
    if (partGeo.index) {
      const idx = partGeo.index.array;
      for (let i = 0; i < idx.length; i++) indices.push(baseVert + idx[i]);
    } else {
      for (let i = 0; i < p.count; i++) indices.push(baseVert + i);
    }
  };

  // Gnarled twisted desert wood stem
  const stem = new THREE.CylinderGeometry(0.06, 0.13, 0.48, 5);
  appendPart(stem, 0, 0.20, 0, 1, 1, 1, new THREE.Color(0x3a2a1d), new THREE.Color(0x564332), 0.08);
  stem.dispose();

  // 4 overlapping irregular foliage canopy puffs
  const puff = new THREE.IcosahedronGeometry(0.46, 1);
  const darkSage = new THREE.Color(0x28321e);
  const sunSage = new THREE.Color(0x57633b);
  const lobes = [
    { x: -0.18, y: 0.52, z: 0.10, sx: 1.15, sy: 0.72, sz: 1.05 },
    { x: 0.22, y: 0.58, z: -0.08, sx: 1.05, sy: 0.78, sz: 1.12 },
    { x: 0.02, y: 0.74, z: 0.06, sx: 0.95, sy: 0.68, sz: 0.92 },
    { x: -0.08, y: 0.44, z: -0.22, sx: 0.88, sy: 0.62, sz: 0.90 },
  ];
  for (const lb of lobes) {
    appendPart(puff, lb.x, lb.y, lb.z, lb.sx, lb.sy, lb.sz, darkSage, sunSage, 0.22);
  }
  puff.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface PropChunk {
  sStart: number;
  sEnd: number;
  group: THREE.Group;
}

export function buildCanyonProps(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  isSoftware = false
): PropInstancerRig {
  const rootGroup = new THREE.Group();
  const dummy = new THREE.Object3D();
  // Dedicated RNG so prop adjustments never perturb encounter/bridge layout
  const propRng = new SeededRandom(`${path.seed}-props-v2`);

  const rockMat = createCanyonRockMaterial(uniforms, { hasTrailInfo: false, keySuffix: 'prop-rock' });
  const rockVariants = [
    createSandstoneBlockGeometry(1, 1),
    createSandstoneBlockGeometry(2, 1),
    createSandstoneBlockGeometry(3, 1),
    createSandstoneBlockGeometry(4, 0),
  ];

  const grassGeo = createBunchgrassGeometry();
  const grassMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    grassMat,
    uniforms,
    0.065,
    new THREE.Color(0.95, 0.78, 0.36),
    'prop-bunchgrass-wind'
  );

  const agaveGeo = createAgaveGeometry();
  const agaveMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.66,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    agaveMat,
    uniforms,
    0.018,
    new THREE.Color(0.46, 0.64, 0.32),
    'prop-agave-wind'
  );

  const juniperGeo = createDesertJuniperGeometry();
  const juniperMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
  });
  applyCanyonFoliageShader(
    juniperMat,
    uniforms,
    0.024,
    new THREE.Color(0.50, 0.56, 0.26),
    'prop-juniper-wind'
  );

  const chunkCount = 8;
  const chunkSpan = path.totalLength / chunkCount;
  const propChunks: PropChunk[] = [];

  for (let ci = 0; ci < chunkCount; ci++) {
    const sStart = ci * chunkSpan;
    const sEnd = (ci + 1) * chunkSpan;
    const chunkGroup = new THREE.Group();
    rootGroup.add(chunkGroup);
    propChunks.push({ sStart, sEnd, group: chunkGroup });

    const variantMatrices: THREE.Matrix4[][] = [[], [], [], []];
    const grassTransforms: THREE.Matrix4[] = [];
    const agaveTransforms: THREE.Matrix4[] = [];
    const juniperTransforms: THREE.Matrix4[] = [];

    const populateTrailSegment = (branch: PathBranch, segMinS: number, segMaxS: number) => {
      const lo = Math.max(segMinS, sStart);
      const hi = Math.min(segMaxS, sEnd);
      if (hi <= lo) return;

      const isBlockedBridgeOrFork = (s: number) => {
        const ps = path.samplePath(s, branch);
        if (ps.onBridge) return true;
        // Keep bridge approaches & landings clear on BOTH branches so cliff-toe rocks never block a bridge portal
        if (path.bridges.some((br) => s > br.sStart - 14 && s < br.sEnd + 14)) {
          return true;
        }
        if (Math.abs(s - path.forkZone.sSplitDecision) < 14) return true;
        if (Math.abs(s - path.forkZone.sMergeEnd) < 12) return true;
        return false;
      };

      // 1. Hero trailside outcrops & intermittent outer-gorge sandstone parapets (strictly outside riding corridor!)
      for (let s = lo; s < hi; s += propRng.range(4.8, 8.6)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        // wallSign = +1 when cliff wall is on left (-d) & gorge is on right (+d); -1 when on Right Canyon Wall!
        const wallSign = ps.wallSide === 1 ? -1 : 1;

        const nearFeature =
          path.drops.some((dr) => dr.branch === branch && s > dr.sLipStart - 12 && s < dr.sSlopeEnd + 10) ||
          path.kickers.some((k) => k.branch === branch && s > k.sStart - 6 && s < k.sEnd + 8);

        // Inner cliff-toe stratified outcrops (offset by true rock radius so they NEVER intrude onto the riding lane!)
        const inSX = propRng.range(1.4, 2.8);
        const inSY = propRng.range(1.0, 2.3);
        const inSZ = propRng.range(1.4, 3.0);
        const inRad = Math.max(inSX, inSZ) * 1.28;
        const innerD = -wallSign * (ps.halfWidth + 0.65 + inRad * 0.92 + propRng.range(0.0, 1.2));
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * innerD,
          ps.ledgeY + propRng.range(0.0, 0.7),
          ps.trailPos.z + ps.right2D.z * innerD
        );
        dummy.rotation.set(
          propRng.range(-0.16, 0.16),
          propRng.range(0, Math.PI * 2),
          propRng.range(-0.16, 0.16)
        );
        dummy.scale.set(inSX, inSY, inSZ);
        dummy.position.y = Math.min(dummy.position.y, ps.ledgeY + inSY * 0.25);
        dummy.updateMatrix();
        variantMatrices[propRng.int(0, 2)].push(dummy.matrix.clone());

        // Protruding 3D sandstone cliff-face ledges high up (8..18m) & deeply embedded so they NEVER block path or camera
        if (propRng.chance(0.50)) {
          const cliffH = propRng.range(8.0, 18.0);
          const retreatEst = Math.pow(cliffH / 38.0, 1.12) * 12.5;
          const crSX = propRng.range(3.0, 5.2);
          const crSY = propRng.range(1.4, 2.6);
          const crSZ = propRng.range(3.0, 5.2);
          const crRad = Math.max(crSX, crSZ) * 1.28;
          const cragD = -wallSign * (ps.halfWidth + 2.4 + retreatEst + crRad * 0.95);
          dummy.position.set(
            ps.trailPos.x + ps.right2D.x * cragD,
            ps.ledgeY + cliffH,
            ps.trailPos.z + ps.right2D.z * cragD
          );
          dummy.rotation.set(
            propRng.range(-0.08, 0.08),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.08, 0.08)
          );
          dummy.scale.set(crSX, crSY, crSZ);
          dummy.updateMatrix();
          variantMatrices[propRng.int(0, 2)].push(dummy.matrix.clone());
        }

        // Intermittent outer-gorge framing sandstone parapets (strictly outside outer trail lip!)
        const inForkApproach =
          branch === 'main' && s > path.forkZone.sWidenStart - 6 && s < path.forkZone.sSplitDecision + 14;
        if (!nearFeature && !inForkApproach && Math.sin(s * 0.032 + 1.1) > 0.35 && propRng.chance(0.55)) {
          const outSX = propRng.range(1.1, 2.2);
          const outSY = propRng.range(0.8, 1.8);
          const outSZ = propRng.range(1.2, 2.4);
          const outRad = Math.max(outSX, outSZ) * 1.28;
          const outerD = wallSign * (ps.halfWidth + 0.85 + outRad * 0.95);
          dummy.position.set(
            ps.trailPos.x + ps.right2D.x * outerD,
            ps.ledgeY - outSY * propRng.range(0.28, 0.45),
            ps.trailPos.z + ps.right2D.z * outerD
          );
          dummy.rotation.set(
            propRng.range(-0.14, 0.14),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.14, 0.14)
          );
          dummy.scale.set(outSX, outSY, outSZ);
          dummy.updateMatrix();
          variantMatrices[propRng.int(0, 2)].push(dummy.matrix.clone());
        }
      }

      // 2. Trail-margin cobbles & sandstone shards (small & tucked strictly to outer shoulders)
      for (let s = lo; s < hi; s += propRng.range(2.2, 3.8)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const side = propRng.chance(0.58) ? -wallSign : wallSign;
        const d = side * ps.halfWidth * propRng.range(0.88, 1.06);
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * d,
          ps.ledgeY + 0.01,
          ps.trailPos.z + ps.right2D.z * d
        );
        dummy.rotation.set(
          propRng.range(-0.22, 0.22),
          propRng.range(0, Math.PI * 2),
          propRng.range(-0.22, 0.22)
        );
        const sc = propRng.range(0.14, 0.28);
        dummy.scale.set(sc * propRng.range(1.0, 1.4), sc * 0.48, sc * propRng.range(0.9, 1.3));
        dummy.updateMatrix();
        variantMatrices[3].push(dummy.matrix.clone());
      }

      // 3. Sunlit Golden-Olive Bunchgrass Tufts
      for (let s = lo; s < hi; s += propRng.range(2.3, 3.7)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const nearDrop = path.drops.some(
          (dr) => dr.branch === branch && s > dr.sLipStart - 3 && s < dr.sLipEnd + 5
        );
        if (nearDrop) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;

        const clumpCount = propRng.int(1, 2);
        for (let c = 0; c < clumpCount; c++) {
          const onWallSide = propRng.chance(0.62);
          const side = onWallSide ? -wallSign : wallSign;
          const d = side * ps.halfWidth * propRng.range(0.84, 1.06);
          dummy.position.set(
            ps.trailPos.x + ps.right2D.x * d,
            ps.ledgeY + (onWallSide ? 0.06 : -0.01),
            ps.trailPos.z + ps.right2D.z * d
          );
          dummy.rotation.set(
            propRng.range(-0.08, 0.08),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.08, 0.08)
          );
          const sc = propRng.range(0.8, 1.42);
          dummy.scale.set(sc, sc * propRng.range(0.85, 1.25), sc);
          dummy.updateMatrix();
          grassTransforms.push(dummy.matrix.clone());
        }
      }

      // 4. Spiky Desert Agave Rosettes
      for (let s = lo; s < hi; s += propRng.range(10, 17)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const side = propRng.chance(0.55) ? -wallSign : wallSign;
        const d = side * ps.halfWidth * propRng.range(0.88, 1.05);
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * d,
          ps.ledgeY + 0.01,
          ps.trailPos.z + ps.right2D.z * d
        );
        dummy.rotation.set(0, propRng.range(0, Math.PI * 2), 0);
        dummy.scale.setScalar(propRng.range(0.85, 1.45));
        dummy.updateMatrix();
        agaveTransforms.push(dummy.matrix.clone());
      }

      // 5. Gnarled Desert Blackbrush / Dwarf Pinyon-Juniper Shrubs tucked along cliff toes & outer ledges
      for (let s = lo; s < hi; s += propRng.range(7.5, 13.5)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const onWallSide = propRng.chance(0.68);
        const d = onWallSide
          ? -wallSign * (ps.halfWidth + propRng.range(0.75, 1.85))
          : wallSign * (ps.halfWidth + propRng.range(0.75, 1.55));
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * d,
          ps.ledgeY + (onWallSide ? propRng.range(0.05, 0.45) : -0.18),
          ps.trailPos.z + ps.right2D.z * d
        );
        dummy.rotation.set(
          propRng.range(-0.1, 0.1),
          propRng.range(0, Math.PI * 2),
          propRng.range(-0.1, 0.1)
        );
        const sc = propRng.range(0.85, 1.65);
        dummy.scale.set(sc * propRng.range(0.9, 1.25), sc * propRng.range(0.8, 1.15), sc);
        dummy.updateMatrix();
        juniperTransforms.push(dummy.matrix.clone());
      }
    };

    // Populate entire main route + diverging 'alt' Right-Wall high line!
    populateTrailSegment('main', 12, path.totalLength - 22);
    populateTrailSegment('alt', path.bridges[0].sEnd + 4, path.forkZone.sMergeEnd - 6);

    // 6. Riverbank Boulders, Fallen Inner-Gorge Megaboulders & Multi-Lobe Riparian Tamarisk/Willow Scrub far below
    for (let s = Math.max(18, sStart); s < Math.min(path.totalLength, sEnd); s += propRng.range(9, 15)) {
      const ps = path.samplePath(s, 'main');
      for (const side of [-1, 1]) {
        if (propRng.chance(0.76)) {
          const bankDist = ps.riverHalfWidth + propRng.range(2.2, 11.0);
          dummy.position.set(
            ps.riverCenter.x + ps.riverRight2D.x * side * bankDist,
            ps.riverY + 0.18,
            ps.riverCenter.z + ps.riverRight2D.z * side * bankDist
          );
          const sc = propRng.range(1.8, 3.8);
          dummy.scale.set(sc * 1.25, sc * 0.95, sc * 1.2);
          dummy.rotation.set(0, propRng.range(0, Math.PI * 2), 0);
          dummy.updateMatrix();
          juniperTransforms.push(dummy.matrix.clone());
        }

        // Large fallen sandstone talus megaboulders anchoring the base of the inner gorge cliffs
        // (strictly kept clear of the finish-line river sandbar trail!)
        if (propRng.chance(0.62)) {
          const talusDist = ps.riverHalfWidth + propRng.range(4.5, 16.5);
          const scX = propRng.range(2.6, 6.2);
          const scY = propRng.range(1.6, 4.2);
          const scZ = propRng.range(2.6, 6.0);
          const bx = ps.riverCenter.x + ps.riverRight2D.x * side * talusDist;
          const bz = ps.riverCenter.z + ps.riverRight2D.z * side * talusDist;
          const bRad = Math.max(scX, scZ) * 1.28;
          const distToTrail = Math.hypot(bx - ps.trailPos.x, bz - ps.trailPos.z);
          if (distToTrail < ps.halfWidth + bRad + 3.0 && Math.abs(ps.ledgeY - ps.riverY) < 18.0) continue;
          dummy.position.set(
            bx,
            ps.riverY + propRng.range(0.0, 2.2) + scY * 0.15,
            bz
          );
          dummy.rotation.set(
            propRng.range(-0.18, 0.18),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.18, 0.18)
          );
          dummy.scale.set(scX, scY, scZ);
          dummy.updateMatrix();
          variantMatrices[propRng.int(0, 2)].push(dummy.matrix.clone());
        }
      }
    }

    for (let v = 0; v < rockVariants.length; v++) {
      const mats = variantMatrices[v];
      if (mats.length === 0) continue;
      const inst = new THREE.InstancedMesh(rockVariants[v], rockMat, mats.length);
      inst.castShadow = v < 3;
      inst.receiveShadow = true;
      for (let i = 0; i < mats.length; i++) inst.setMatrixAt(i, mats[i]);
      inst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(inst);
    }

    if (grassTransforms.length > 0) {
      const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassTransforms.length);
      grassInst.castShadow = !isSoftware;
      grassInst.receiveShadow = true;
      for (let i = 0; i < grassTransforms.length; i++) grassInst.setMatrixAt(i, grassTransforms[i]);
      grassInst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(grassInst);
    }

    if (agaveTransforms.length > 0) {
      const agaveInst = new THREE.InstancedMesh(agaveGeo, agaveMat, agaveTransforms.length);
      agaveInst.castShadow = !isSoftware;
      agaveInst.receiveShadow = true;
      for (let i = 0; i < agaveTransforms.length; i++) agaveInst.setMatrixAt(i, agaveTransforms[i]);
      agaveInst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(agaveInst);
    }

    if (juniperTransforms.length > 0) {
      const junInst = new THREE.InstancedMesh(juniperGeo, juniperMat, juniperTransforms.length);
      junInst.castShadow = !isSoftware;
      junInst.receiveShadow = true;
      for (let i = 0; i < juniperTransforms.length; i++) junInst.setMatrixAt(i, juniperTransforms[i]);
      junInst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(junInst);
    }
  }

  // 7. Rustic Weathered Timber Warning Posts before Strata Drops AND Mandatory Gorge Bridge Crossings
  const postMat = new THREE.MeshStandardMaterial({ color: 0x563620, roughness: 0.9 });
  applyCanyonAerialHaze(postMat, uniforms, 'prop-post');
  const signMat = new THREE.MeshStandardMaterial({ color: 0xd99b38, roughness: 0.7 });
  applyCanyonAerialHaze(signMat, uniforms, 'prop-sign');

  const postGeo = new THREE.CylinderGeometry(0.08, 0.1, 1.7, 6);
  const signGeo = new THREE.BoxGeometry(0.95, 0.56, 0.1);

  for (const dr of path.drops) {
    for (const lead of [28, 13]) {
      const sSign = Math.max(40, dr.sLipStart - lead);
      const ps = path.samplePath(sSign, dr.branch);
      if (ps.onBridge) continue;
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const sideSign = lead === 28 ? -1 : 1;
      const d = sideSign * (ps.halfWidth - 0.55);

      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(
        ps.trailPos.x + ps.right2D.x * d,
        ps.ledgeY + 0.82,
        ps.trailPos.z + ps.right2D.z * d
      );
      post.castShadow = true;

      const board = new THREE.Mesh(signGeo, signMat);
      board.position.set(post.position.x, ps.ledgeY + 1.5, post.position.z);
      board.rotation.y = yaw;
      board.castShadow = true;

      rootGroup.add(post, board);
    }
  }

  // Bridge approach marker posts on mandatory & main-merge crossings
  for (const br of path.bridges) {
    if (br.role === 'optional_fork') continue;
    const sWarn = br.sStart - 16;
    const ps = path.samplePath(sWarn, br.branch);
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    for (const side of [-1, 1]) {
      const d = side * (ps.halfWidth - 0.55);
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(
        ps.trailPos.x + ps.right2D.x * d,
        ps.ledgeY + 0.82,
        ps.trailPos.z + ps.right2D.z * d
      );
      post.castShadow = true;
      const board = new THREE.Mesh(signGeo, signMat);
      board.position.set(post.position.x, ps.ledgeY + 1.5, post.position.z);
      board.rotation.y = yaw;
      board.castShadow = true;
      rootGroup.add(post, board);
    }
  }

  return {
    group: rootGroup,
    updateVisibility(playerS: number) {
      for (const pc of propChunks) {
        pc.group.visible = pc.sEnd >= playerS - 160 && pc.sStart <= playerS + 720;
      }
    },
    dispose() {
      rockMat.dispose();
      for (const g of rockVariants) g.dispose();
      grassGeo.dispose();
      grassMat.dispose();
      agaveGeo.dispose();
      agaveMat.dispose();
      juniperGeo.dispose();
      juniperMat.dispose();
      postGeo.dispose();
      signGeo.dispose();
      postMat.dispose();
      signMat.dispose();
    },
  };
}
