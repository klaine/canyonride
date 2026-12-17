import * as THREE from 'three';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import type { CanyonPath } from './CanyonPath';
import { BoostPadDef, evalStuntFrame, StuntDef } from './StuntTrack';
import { createWarningBoardTexture } from './TurnSigns';
import type { SolidStructureColliderData } from './WorldObstacles';

export interface StuntLandmarksRig {
  structures: SolidStructureColliderData[];
  lanternPositions: THREE.Vector3[];
  dispose: () => void;
}

/**
 * Builds monumental frontier-canyon 3D stunt structures:
 * - Death Loops: 360-deg vertical helical timber & riveted-iron stunt trusses with guide lanterns & entry arch
 * - Corkscrews: 360-deg axial barrel-roll timber ribbons with tubular iron rails & rib hoops
 * - Boost Strips: glowing heated iron launch rails / geothermal steam launch grates before uphill stunts & step-ups
 */
export function buildStuntStructures(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms
): StuntLandmarksRig {
  const structures: SolidStructureColliderData[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const disposables: { dispose: () => void }[] = [];

  if (path.stunts.length === 0 && path.boostPads.length === 0) {
    return { structures, lanternPositions, dispose: () => {} };
  }

  const deckMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: uniforms.planks.armMap,
    color: 0xc89a6e,
    roughness: 0.84,
    metalness: 0.06,
    side: THREE.DoubleSide,
  });
  applyCanyonAerialHaze(deckMat, uniforms, 'stunt-deck-planks');

  const timberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x6f4a2e,
    roughness: 0.92,
    metalness: 0.04,
  });
  applyCanyonAerialHaze(timberMat, uniforms, 'stunt-heavy-timber');

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x3b3330,
    roughness: 0.5,
    metalness: 0.78,
  });
  applyCanyonAerialHaze(ironMat, uniforms, 'stunt-iron');

  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xffa838,
    emissive: 0xe85a12,
    emissiveIntensity: 1.35,
    roughness: 0.35,
    metalness: 0.15,
    side: THREE.DoubleSide,
  });
  applyCanyonAerialHaze(stripeMat, uniforms, 'stunt-stripe');

  const boostRailMat = new THREE.MeshStandardMaterial({
    color: 0xffd274,
    emissive: 0xff6a14,
    emissiveIntensity: 2.4,
    roughness: 0.25,
    metalness: 0.65,
  });
  applyCanyonAerialHaze(boostRailMat, uniforms, 'boost-rail');

  const boostSteamMat = new THREE.MeshStandardMaterial({
    color: 0x9ef6ff,
    emissive: 0x26c6da,
    emissiveIntensity: 2.2,
    roughness: 0.28,
    metalness: 0.35,
  });
  applyCanyonAerialHaze(boostSteamMat, uniforms, 'boost-steam');

  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xffe29a,
    emissive: 0xff8424,
    emissiveIntensity: 3.6,
    roughness: 0.2,
  });

  const loopBoardTex = createWarningBoardTexture('DEATH LOOP!', '#d9381e');
  const loopBoardMat = new THREE.MeshStandardMaterial({ map: loopBoardTex, roughness: 0.72 });
  applyCanyonAerialHaze(loopBoardMat, uniforms, 'stunt-loop-board');

  const corkBoardTex = createWarningBoardTexture('CORKSCREW!', '#d9721e');
  const corkBoardMat = new THREE.MeshStandardMaterial({ map: corkBoardTex, roughness: 0.72 });
  applyCanyonAerialHaze(corkBoardMat, uniforms, 'stunt-cork-board');

  disposables.push(
    deckMat,
    timberMat,
    ironMat,
    stripeMat,
    boostRailMat,
    boostSteamMat,
    lanternMat,
    loopBoardTex,
    loopBoardMat,
    corkBoardTex,
    corkBoardMat
  );

  for (const stunt of path.stunts) {
    const grp = buildSingleStunt(
      stunt,
      deckMat,
      timberMat,
      ironMat,
      stripeMat,
      lanternMat,
      stunt.kind === 'death_loop' ? loopBoardMat : corkBoardMat,
      lanternPositions,
      disposables
    );
    structures.push({ sStart: stunt.sStart - 12, sEnd: stunt.sEnd + 12, object: grp });
  }

  for (const bp of path.boostPads) {
    const grp = buildBoostPad(path, bp, ironMat, bp.style === 'steam_jet' ? boostSteamMat : boostRailMat, lanternPositions, disposables);
    structures.push({ sStart: bp.sStart - 6, sEnd: bp.sEnd + 6, object: grp });
  }

  return {
    structures,
    lanternPositions,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

function buildSingleStunt(
  stunt: StuntDef,
  deckMat: THREE.MeshStandardMaterial,
  timberMat: THREE.MeshStandardMaterial,
  ironMat: THREE.MeshStandardMaterial,
  stripeMat: THREE.MeshStandardMaterial,
  lanternMat: THREE.MeshStandardMaterial,
  boardMat: THREE.MeshStandardMaterial,
  lanternPositions: THREE.Vector3[],
  disposables: { dispose: () => void }[]
): THREE.Group {
  const grp = new THREE.Group();
  const segs = stunt.kind === 'death_loop' ? 124 : 112;
  const hw = stunt.halfWidth;
  const thick = 0.34;

  // 1. Continuous 3D Swept Box-Beam Deck (top riding surface + bottom soffit + left/right iron fascias)
  const deckPos: number[] = [];
  const deckUv: number[] = [];
  const deckIdx: number[] = [];

  const leftRailPts: THREE.Vector3[] = [];
  const rightRailPts: THREE.Vector3[] = [];
  const stripePos: number[] = [];
  const stripeIdx: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const f = evalStuntFrame(stunt, u, 0);
    const vCoord = u * (stunt.arcLength * 0.35);

    const tL = f.pos.clone().addScaledVector(f.binormal, -hw);
    const tR = f.pos.clone().addScaledVector(f.binormal, hw);
    const bL = tL.clone().addScaledVector(f.normal, -thick);
    const bR = tR.clone().addScaledVector(f.normal, -thick);

    deckPos.push(
      tL.x, tL.y, tL.z,
      tR.x, tR.y, tR.z,
      bR.x, bR.y, bR.z,
      bL.x, bL.y, bL.z
    );
    deckUv.push(0, vCoord, 1, vCoord, 1, vCoord, 0, vCoord);

    // Subtle center glowing guide stripe raised 3cm above the timber deck
    const sL = f.pos.clone().addScaledVector(f.binormal, -0.32).addScaledVector(f.normal, 0.03);
    const sR = f.pos.clone().addScaledVector(f.binormal, 0.32).addScaledVector(f.normal, 0.03);
    stripePos.push(sL.x, sL.y, sL.z, sR.x, sR.y, sR.z);

    if (i % 2 === 0 || i === segs) {
      leftRailPts.push(tL.clone().addScaledVector(f.normal, 0.42));
      rightRailPts.push(tR.clone().addScaledVector(f.normal, 0.42));
    }
  }

  for (let i = 0; i < segs; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    // Top face (0-1), Right face (1-2), Bottom face (2-3), Left face (3-0)
    for (let k = 0; k < 4; k++) {
      const kNext = (k + 1) % 4;
      deckIdx.push(a + k, a + kNext, b + k, a + kNext, b + kNext, b + k);
    }
    const sa = i * 2;
    const sb = (i + 1) * 2;
    stripeIdx.push(sa, sa + 1, sb, sa + 1, sb + 1, sb);
  }

  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(deckUv, 2));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();
  disposables.push(deckGeo);

  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.castShadow = true;
  deckMesh.receiveShadow = true;
  grp.add(deckMesh);

  const stripeGeo = new THREE.BufferGeometry();
  stripeGeo.setAttribute('position', new THREE.Float32BufferAttribute(stripePos, 3));
  stripeGeo.setIndex(stripeIdx);
  stripeGeo.computeVertexNormals();
  disposables.push(stripeGeo);
  const stripeMesh = new THREE.Mesh(stripeGeo, stripeMat);
  stripeMesh.userData.nonBlocking = true;
  grp.add(stripeMesh);

  // 2. Twin Riveted Iron Tubular Side Guard Rails following the full 3D curve
  for (const pts of [leftRailPts, rightRailPts]) {
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = new THREE.TubeGeometry(curve, Math.max(48, pts.length * 2), 0.12, 6, false);
    disposables.push(tubeGeo);
    const rail = new THREE.Mesh(tubeGeo, ironMat);
    rail.castShadow = true;
    grp.add(rail);
  }

  // 3. Structural Support Trusses, Rib Frames & Glowing Guide Lanterns
  const lanternGeo = new THREE.SphereGeometry(0.24, 8, 6);
  const ribGeo = new THREE.BoxGeometry(hw * 2.25, 0.28, 0.28);
  const postGeo = new THREE.CylinderGeometry(0.22, 0.28, 1.0, 7);
  disposables.push(lanternGeo, ribGeo, postGeo);

  const ribCount = stunt.kind === 'death_loop' ? 18 : 14;
  const matBasis = new THREE.Matrix4();
  const qRib = new THREE.Quaternion();
  const lowEndY = Math.min(stunt.anchorPos.y, stunt.anchorPos.y + stunt.deltaY);
  const baseFloorY = lowEndY - 26;

  for (let r = 1; r < ribCount; r++) {
    const u = r / ribCount;
    const f = evalStuntFrame(stunt, u, 0);
    const back = f.tangent.clone().negate();
    matBasis.makeBasis(f.binormal, f.normal, back);
    qRib.setFromRotationMatrix(matBasis);

    // Underside iron cross-rib truss
    const rib = new THREE.Mesh(ribGeo, ironMat);
    rib.position.copy(f.pos).addScaledVector(f.normal, -thick - 0.12);
    rib.quaternion.copy(qRib);
    rib.castShadow = true;
    grp.add(rib);

    // Glowing amber guide lanterns perched on both side rails so the loop silhouette blazes from 300m away!
    if (r % 2 === 0) {
      for (const side of [-1, 1]) {
        const lPos = f.pos
          .clone()
          .addScaledVector(f.binormal, side * (hw + 0.18))
          .addScaledVector(f.normal, 0.68);
        const bulb = new THREE.Mesh(lanternGeo, lanternMat);
        bulb.position.copy(lPos);
        bulb.userData.nonBlocking = true;
        grp.add(bulb);
        if (side === 1 && r % 4 === 0) lanternPositions.push(lPos);
      }
    }

    // Grounded heavy timber trestle legs supporting the lower half & lateral overhang of the loop/corkscrew
    if (f.normal.y > 0.15 && (r % 3 === 0 || r === 1 || r === ribCount - 1)) {
      const dropH = Math.max(4, f.pos.y - baseFloorY);
      for (const side of [-1, 1]) {
        const top = f.pos
          .clone()
          .addScaledVector(f.binormal, side * (hw - 0.35))
          .addScaledVector(f.normal, -thick);
        const leg = new THREE.Mesh(postGeo, timberMat);
        leg.scale.set(1, dropH, 1);
        leg.position.set(top.x, top.y - dropH * 0.5, top.z);
        leg.castShadow = true;
        grp.add(leg);
      }
    }
  }

  // Diagonal A-frame bracing towers anchoring the tall upper ring of a Death Loop to the canyon rim!
  if (stunt.kind === 'death_loop') {
    for (const uSide of [0.28, 0.72]) {
      const f = evalStuntFrame(stunt, uSide, 0);
      const braceTop = f.pos.clone().addScaledVector(f.normal, -0.5);
      const braceBot = new THREE.Vector3(
        braceTop.x - stunt.right.x * Math.sign(stunt.latShift || 1) * 5.0,
        lowEndY - 18,
        braceTop.z - stunt.right.z * Math.sign(stunt.latShift || 1) * 5.0
      );
      const vec = new THREE.Vector3().subVectors(braceTop, braceBot);
      const len = vec.length();
      const strut = new THREE.Mesh(postGeo, timberMat);
      strut.scale.set(1.45, len, 1.45);
      strut.position.addVectors(braceTop, braceBot).multiplyScalar(0.5);
      strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vec.normalize());
      strut.castShadow = true;
      grp.add(strut);
    }
  }

  // 4. Dramatic Frontier Entry Gantry Arch & Warning Board at u = 0.02
  const fEntry = evalStuntFrame(stunt, 0.02, 0);
  const entryGrp = new THREE.Group();
  entryGrp.position.copy(fEntry.pos);
  entryGrp.rotation.y = Math.atan2(-stunt.forward.x, -stunt.forward.z);

  const gantryH = 5.4;
  const gantryPostGeo = new THREE.CylinderGeometry(0.22, 0.28, gantryH, 7);
  const beamGeo = new THREE.BoxGeometry(hw * 2 + 1.4, 0.42, 0.42);
  const signGeo = new THREE.BoxGeometry(3.8, 1.05, 0.14);
  disposables.push(gantryPostGeo, beamGeo, signGeo);

  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(gantryPostGeo, timberMat);
    post.position.set(side * (hw + 0.55), gantryH * 0.5, 0);
    post.castShadow = true;
    entryGrp.add(post);
  }
  const beam = new THREE.Mesh(beamGeo, timberMat);
  beam.position.set(0, gantryH, 0);
  beam.castShadow = true;
  const board = new THREE.Mesh(signGeo, boardMat);
  board.position.set(0, gantryH + 0.1, 0.26);
  board.userData.nonBlocking = true;
  entryGrp.add(beam, board);
  grp.add(entryGrp);

  return grp;
}

function buildBoostPad(
  path: CanyonPath,
  bp: BoostPadDef,
  ironMat: THREE.MeshStandardMaterial,
  glowMat: THREE.MeshStandardMaterial,
  lanternPositions: THREE.Vector3[],
  disposables: { dispose: () => void }[]
): THREE.Group {
  const grp = new THREE.Group();
  const span = Math.max(4, bp.sEnd - bp.sStart);
  const steps = Math.max(8, Math.round(span / 2.2));

  // Twin parallel glowing iron boost rails + directional chevron crossbars embedded flush into the trail!
  const leftPts: THREE.Vector3[] = [];
  const rightPts: THREE.Vector3[] = [];
  const railOffset = Math.min(bp.halfWidth * 0.72, 1.45);
  const chevronGeo = new THREE.BoxGeometry(railOffset * 1.9, 0.08, 0.34);
  const tieGeo = new THREE.BoxGeometry(railOffset * 2.2, 0.06, 0.22);
  disposables.push(chevronGeo, tieGeo);

  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const s = bp.sStart + u * span;
    const ps = path.samplePath(s, bp.branch);
    const y = ps.ledgeY + 0.05;
    const cx = ps.trailPos.x + ps.right2D.x * bp.dCenter;
    const cz = ps.trailPos.z + ps.right2D.z * bp.dCenter;

    leftPts.push(new THREE.Vector3(cx - ps.right2D.x * railOffset, y, cz - ps.right2D.z * railOffset));
    rightPts.push(new THREE.Vector3(cx + ps.right2D.x * railOffset, y, cz + ps.right2D.z * railOffset));

    if (i < steps) {
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const pitch = Math.atan(ps.slopeTan);
      const bar = new THREE.Mesh(i % 2 === 0 ? chevronGeo : tieGeo, i % 2 === 0 ? glowMat : ironMat);
      bar.position.set(cx, y + 0.01, cz);
      bar.rotation.set(pitch, yaw, 0, 'YXZ');
      bar.userData.nonBlocking = true;
      grp.add(bar);
      if (i === Math.floor(steps * 0.5)) {
        lanternPositions.push(new THREE.Vector3(cx, y + 1.2, cz));
      }
    }
  }

  for (const pts of [leftPts, rightPts]) {
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = new THREE.TubeGeometry(curve, steps * 2, 0.09, 6, false);
    disposables.push(tubeGeo);
    const rail = new THREE.Mesh(tubeGeo, glowMat);
    rail.userData.nonBlocking = true;
    grp.add(rail);
  }

  return grp;
}
