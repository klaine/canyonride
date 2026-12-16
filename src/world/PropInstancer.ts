import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import { SeededRandom } from '../core/SeededRandom';
import {
  applyCanyonAerialHaze,
  CanyonShaderUniforms,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';

export interface PropInstancerRig {
  group: THREE.Group;
  updateVisibility: (playerS: number) => void;
  dispose: () => void;
}

/**
 * Generates an angular planar-fractured layered sandstone outcrop archetype
 * (80 crisp planar-faceted triangles at detail=1; shaded by dual-scale triplanar rock normal maps).
 */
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

    // Horizontal stepped sandstone strata shelves (flat-topped overhanging ledges like image_2.png)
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

/**
 * Generates a 10-blade dry golden-olive desert bunchgrass clump with vertex colors.
 */
function createBunchgrassGeometry(): THREE.BufferGeometry {
  const bladeCount = 10;
  const segsPerBlade = 2;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const rng = new SeededRandom('desert-bunchgrass');

  const rootCol = new THREE.Color(0x3a321b);
  const midCol = new THREE.Color(0x8a7d48);
  const tipCol = new THREE.Color(0xcfb87c);
  const tmpCol = new THREE.Color();

  let vertOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const az = (b / bladeCount) * Math.PI * 2 + rng.range(-0.24, 0.24);
    const lean = rng.range(0.24, 0.76);
    const height = rng.range(0.45, 0.85);
    const baseW = rng.range(0.036, 0.055);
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
      const cy = height * (t - 0.16 * t * t);
      const halfW = baseW * (1.0 - t * 0.88);

      positions.push(
        cx - sideX * halfW, cy, cz - sideZ * halfW,
        cx + sideX * halfW, cy, cz + sideZ * halfW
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

/**
 * Generates a spiky 12-blade desert agave / yucca succulent rosette with dusty sage vertex colors.
 */
function createAgaveGeometry(): THREE.BufferGeometry {
  const bladeCount = 12;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const coreCol = new THREE.Color(0x2c3c27);
  const tipCol = new THREE.Color(0x5d7a54);

  let vertOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const ring = b < 5 ? 0 : 1;
    const ringFrac = ring === 0 ? b / 5 : (b - 5) / 7;
    const az = ringFrac * Math.PI * 2 + ring * 0.35;
    const tilt = ring === 0 ? 0.36 : 0.88;
    const len = ring === 0 ? 0.56 : 0.72;
    const w = 0.088;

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
      -sideX * w, 0.02, -sideZ * w,
      sideX * w, 0.02, sideZ * w,
      midX - sideX * w * 0.72, midY, midZ - sideZ * w * 0.72,
      midX + sideX * w * 0.72, midY, midZ + sideZ * w * 0.72,
      tipX, tipY, tipZ
    );

    colors.push(
      coreCol.r, coreCol.g, coreCol.b,
      coreCol.r, coreCol.g, coreCol.b,
      tipCol.r, tipCol.g, tipCol.b,
      tipCol.r, tipCol.g, tipCol.b,
      tipCol.r * 1.08, tipCol.g * 1.08, tipCol.b * 1.08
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

  const rockMat = createCanyonRockMaterial(uniforms, { hasTrailInfo: false, keySuffix: 'prop-rock' });
  const rockVariants = [
    createSandstoneBlockGeometry(1, 1),
    createSandstoneBlockGeometry(2, 1),
    createSandstoneBlockGeometry(3, 1),
    createSandstoneBlockGeometry(4, 0), // crisp 20-face cobble
  ];

  const grassGeo = createBunchgrassGeometry();
  const grassMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyCanyonAerialHaze(grassMat, uniforms, 'prop-bunchgrass');

  const agaveGeo = createAgaveGeometry();
  const agaveMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyCanyonAerialHaze(agaveMat, uniforms, 'prop-agave');

  const riverBushGeo = new THREE.IcosahedronGeometry(0.65, 0);
  const riverBushMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
  });
  applyCanyonAerialHaze(riverBushMat, uniforms, 'prop-river-scrub');
  const riverGreens = [new THREE.Color(0x434d2c), new THREE.Color(0x525732), new THREE.Color(0x364123)];

  // Chunk props into 8 spatial arc-length groups (~290m each) so distant geometry is culled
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
    const riverBushMats: THREE.Matrix4[] = [];
    const riverBushCols: THREE.Color[] = [];

    // 1. Hero trailside outcrops & intermittent outer-rim sandstone parapets
    for (let s = Math.max(10, sStart); s < Math.min(path.totalLength - 22, sEnd); s += path.rng.range(4.8, 8.6)) {
      const ps = path.samplePath(s);
      const nearFeature =
        path.drops.some((dr) => s > dr.sLipStart - 12 && s < dr.sSlopeEnd + 10) ||
        path.kickers.some((k) => s > k.sStart - 6 && s < k.sEnd + 8);

      // Inner wall base stratified outcrops
      const innerD = -ps.halfWidth - path.rng.range(1.2, 3.6);
      dummy.position.set(
        ps.trailPos.x + ps.right2D.x * innerD,
        ps.ledgeY + path.rng.range(0.0, 1.3),
        ps.trailPos.z + ps.right2D.z * innerD
      );
      dummy.rotation.set(
        path.rng.range(-0.18, 0.18),
        path.rng.range(0, Math.PI * 2),
        path.rng.range(-0.18, 0.18)
      );
      dummy.scale.set(path.rng.range(1.6, 3.5), path.rng.range(1.1, 2.7), path.rng.range(1.6, 3.8));
      dummy.updateMatrix();
      variantMatrices[path.rng.int(0, 2)].push(dummy.matrix.clone());

      // Intermittent outer-rim craggy sandstone framing parapets (35% coverage, 65% open vista)
      if (!nearFeature && Math.sin(s * 0.032 + 1.1) > 0.35 && path.rng.chance(0.55)) {
        const outerD = ps.halfWidth + path.rng.range(1.4, 3.1);
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * outerD,
          ps.ledgeY + path.rng.range(-0.2, 1.1),
          ps.trailPos.z + ps.right2D.z * outerD
        );
        dummy.rotation.set(
          path.rng.range(-0.15, 0.15),
          path.rng.range(0, Math.PI * 2),
          path.rng.range(-0.15, 0.15)
        );
        dummy.scale.set(path.rng.range(1.2, 2.8), path.rng.range(0.9, 2.3), path.rng.range(1.4, 3.2));
        dummy.updateMatrix();
        variantMatrices[path.rng.int(0, 2)].push(dummy.matrix.clone());
      }
    }

    // 2. Trail-margin sand cobbles & flat sandstone shards
    for (let s = Math.max(14, sStart); s < Math.min(path.totalLength - 24, sEnd); s += path.rng.range(2.2, 3.8)) {
      const ps = path.samplePath(s);
      const side = path.rng.chance(0.58) ? -1 : 1;
      const d = side * ps.halfWidth * path.rng.range(0.62, 1.02);
      dummy.position.set(
        ps.trailPos.x + ps.right2D.x * d,
        ps.ledgeY + 0.02,
        ps.trailPos.z + ps.right2D.z * d
      );
      dummy.rotation.set(
        path.rng.range(-0.25, 0.25),
        path.rng.range(0, Math.PI * 2),
        path.rng.range(-0.25, 0.25)
      );
      const sc = path.rng.range(0.18, 0.46);
      dummy.scale.set(sc * path.rng.range(1.0, 1.5), sc * 0.65, sc * path.rng.range(0.9, 1.4));
      dummy.updateMatrix();
      variantMatrices[3].push(dummy.matrix.clone());
    }

    // 3. Dry Golden-Olive Bunchgrass Tufts
    for (let s = Math.max(12, sStart); s < Math.min(path.totalLength - 22, sEnd); s += path.rng.range(2.4, 3.8)) {
      const ps = path.samplePath(s);
      const nearDrop = path.drops.some((dr) => s > dr.sLipStart - 3 && s < dr.sLipEnd + 5);
      if (nearDrop) continue;

      const clumpCount = path.rng.int(1, 2);
      for (let c = 0; c < clumpCount; c++) {
        const side = path.rng.chance(0.62) ? -1 : 1;
        const d = side * ps.halfWidth * path.rng.range(0.68, 1.05);
        dummy.position.set(
          ps.trailPos.x + ps.right2D.x * d,
          ps.ledgeY + (side < 0 ? 0.08 : 0.0),
          ps.trailPos.z + ps.right2D.z * d
        );
        dummy.rotation.set(
          path.rng.range(-0.08, 0.08),
          path.rng.range(0, Math.PI * 2),
          path.rng.range(-0.08, 0.08)
        );
        const sc = path.rng.range(0.8, 1.4);
        dummy.scale.set(sc, sc * path.rng.range(0.85, 1.25), sc);
        dummy.updateMatrix();
        grassTransforms.push(dummy.matrix.clone());
      }
    }

    // 4. Spiky Desert Agave Rosettes
    for (let s = Math.max(18, sStart); s < Math.min(path.totalLength - 30, sEnd); s += path.rng.range(10, 18)) {
      const ps = path.samplePath(s);
      const side = path.rng.chance(0.55) ? -1 : 1;
      const d = side * ps.halfWidth * path.rng.range(0.75, 0.98);
      dummy.position.set(
        ps.trailPos.x + ps.right2D.x * d,
        ps.ledgeY + 0.02,
        ps.trailPos.z + ps.right2D.z * d
      );
      dummy.rotation.set(0, path.rng.range(0, Math.PI * 2), 0);
      dummy.scale.setScalar(path.rng.range(0.85, 1.45));
      dummy.updateMatrix();
      agaveTransforms.push(dummy.matrix.clone());
    }

    // 5. Riverbank Boulders & Riparian Scrub far below
    for (let s = Math.max(18, sStart); s < Math.min(path.totalLength, sEnd); s += path.rng.range(12, 20)) {
      const ps = path.samplePath(s);
      for (const side of [-1, 1]) {
        if (path.rng.chance(0.68)) {
          const bankDist = ps.riverHalfWidth + path.rng.range(1.8, 7.5);
          dummy.position.set(
            ps.riverCenter.x + ps.riverRight2D.x * side * bankDist,
            ps.riverY + 0.25,
            ps.riverCenter.z + ps.riverRight2D.z * side * bankDist
          );
          const sc = path.rng.range(1.5, 3.2);
          dummy.scale.set(sc * 1.3, sc * 0.75, sc * 1.2);
          dummy.rotation.set(0, path.rng.range(0, Math.PI * 2), 0);
          dummy.updateMatrix();
          riverBushMats.push(dummy.matrix.clone());
          riverBushCols.push(path.rng.pick(riverGreens));
        }
      }
      if (path.rng.chance(0.55)) {
        const side = path.rng.chance(0.5) ? -1 : 1;
        const bankDist = ps.riverHalfWidth + path.rng.range(3.0, 10.0);
        dummy.position.set(
          ps.riverCenter.x + ps.riverRight2D.x * side * bankDist,
          ps.riverY + 0.45,
          ps.riverCenter.z + ps.riverRight2D.z * side * bankDist
        );
        dummy.rotation.set(0, path.rng.range(0, Math.PI * 2), 0);
        dummy.scale.set(path.rng.range(1.1, 2.5), path.rng.range(0.7, 1.5), path.rng.range(1.1, 2.5));
        dummy.updateMatrix();
        variantMatrices[path.rng.int(0, 2)].push(dummy.matrix.clone());
      }
    }

    for (let v = 0; v < rockVariants.length; v++) {
      const mats = variantMatrices[v];
      if (mats.length === 0) continue;
      const inst = new THREE.InstancedMesh(rockVariants[v], rockMat, mats.length);
      inst.castShadow = v < 3; // tiny cobbles don't need shadow-map passes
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

    if (riverBushMats.length > 0) {
      const rbInst = new THREE.InstancedMesh(riverBushGeo, riverBushMat, riverBushMats.length);
      for (let i = 0; i < riverBushMats.length; i++) {
        rbInst.setMatrixAt(i, riverBushMats[i]);
        rbInst.setColorAt(i, riverBushCols[i]);
      }
      rbInst.instanceMatrix.needsUpdate = true;
      if (rbInst.instanceColor) rbInst.instanceColor.needsUpdate = true;
      chunkGroup.add(rbInst);
    }
  }

  // 6. Rustic Weathered Timber Drop Warning Posts before Strata Drops
  const postMat = new THREE.MeshStandardMaterial({ color: 0x563620, roughness: 0.9 });
  applyCanyonAerialHaze(postMat, uniforms, 'prop-post');
  const signMat = new THREE.MeshStandardMaterial({ color: 0xd99b38, roughness: 0.7 });
  applyCanyonAerialHaze(signMat, uniforms, 'prop-sign');

  const postGeo = new THREE.CylinderGeometry(0.08, 0.1, 1.7, 6);
  const signGeo = new THREE.BoxGeometry(0.95, 0.56, 0.1);

  for (const dr of path.drops) {
    for (const lead of [28, 13]) {
      const sSign = Math.max(40, dr.sLipStart - lead);
      const ps = path.samplePath(sSign);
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

  return {
    group: rootGroup,
    updateVisibility(playerS: number) {
      for (const pc of propChunks) {
        pc.group.visible = pc.sEnd >= playerS - 160 && pc.sStart <= playerS + 680;
      }
    },
    dispose() {
      rockMat.dispose();
      for (const g of rockVariants) g.dispose();
      grassGeo.dispose();
      grassMat.dispose();
      agaveGeo.dispose();
      agaveMat.dispose();
      riverBushGeo.dispose();
      riverBushMat.dispose();
      postGeo.dispose();
      signGeo.dispose();
      postMat.dispose();
      signMat.dispose();
    },
  };
}
