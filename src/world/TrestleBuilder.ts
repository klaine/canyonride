import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createGlowTexture } from './BanditCamp';
import type { CanyonPath } from './CanyonPath';
import type { CliffProbe } from './CliffProbe';
import type { TrestleDef } from './RunLayout';

export interface TrestleBuildResult {
  group: THREE.Group;
  lanternPositions: THREE.Vector3[];
  dispose: () => void;
}

/**
 * Builds a cantilevered frontier wooden mining trestle bolted into the canyon wall:
 * weathered plank decking (snapped open over missing-plank washout bays), twin narrow-gauge iron ore rails,
 * deep cross-braced timber bents plunging down the rock face, and warning lanterns.
 */
export function buildTrestle(
  path: CanyonPath,
  trestle: TrestleDef,
  uniforms: CanyonShaderUniforms,
  cliffAt: CliffProbe
): TrestleBuildResult {
  const group = new THREE.Group();
  const lanternPositions: THREE.Vector3[] = [];
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const hazed = (params: THREE.MeshStandardMaterialParameters) => {
    const mat = track(new THREE.MeshStandardMaterial(params));
    applyCanyonAerialHaze(mat, uniforms);
    return mat;
  };

  const plankMat = hazed({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x8b6748,
    roughness: 0.9,
  });
  const timberMat = hazed({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x5c3e26,
    roughness: 0.94,
  });
  const railMat = hazed({ color: 0x62666b, roughness: 0.36, metalness: 0.85 });
  const lampMat = hazed({ color: 0xff8a4a, emissive: 0xff4c18, emissiveIntensity: 3.6, roughness: 0.3 });
  const glowMat = track(
    new THREE.SpriteMaterial({
      map: track(createGlowTexture([255, 130, 65])),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.48,
    })
  );

  const plankParts: THREE.BufferGeometry[] = [];
  const bentParts: THREE.BufferGeometry[] = [];
  const railParts: THREE.BufferGeometry[] = [];
  const lampParts: THREE.BufferGeometry[] = [];

  const washouts = path.layout.hazards.filter(
    (h) => h.kind === 'washout' && h.s + h.length * 0.5 >= trestle.sStart - 2 && h.s - h.length * 0.5 <= trestle.sEnd + 2
  );
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);

  const makeFrame = (s: number, d: number, yOff: number) => {
    const ps = path.samplePath(s, 'main');
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const pitch = Math.atan(ps.slopeTan);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    return new THREE.Matrix4().compose(path.toWorld(s, d, ps.ledgeY + yOff), q, one);
  };

  // 1. Transverse plank decking + missing outer plank bays + inner narrow-gauge iron ore rails
  const plankPitch = 1.45;
  const railSide = trestle.railSide;
  const railGaugeHalf = 0.56;

  for (let s = trestle.sStart; s <= trestle.sEnd; s += plankPitch) {
    const ps = path.samplePath(s, 'main');
    const hw = ps.halfWidth;
    const wallEdge = railSide * (hw + 0.55);
    const gorgeEdge = -railSide * (hw + 0.15);

    // Check if an outer-bay washout tears away the gorge side of this plank
    const activeGap = washouts.find((w) => Math.abs(s - w.s) < w.length * 0.5 - 0.15);
    let spanStart = Math.min(wallEdge, gorgeEdge);
    let spanEnd = Math.max(wallEdge, gorgeEdge);
    if (activeGap) {
      const gapMin = activeGap.d - activeGap.halfSpan + 0.12;
      const gapMax = activeGap.d + activeGap.halfSpan - 0.12;
      if (railSide < 0) {
        spanEnd = Math.min(spanEnd, gapMin);
      } else {
        spanStart = Math.max(spanStart, gapMax);
      }
    }
    const plankW = spanEnd - spanStart;
    if (plankW > 0.4) {
      const midD = (spanStart + spanEnd) * 0.5;
      const f = makeFrame(s, midD, -0.09);
      plankParts.push(new THREE.BoxGeometry(plankW, 0.2, plankPitch - 0.09).applyMatrix4(f));
    }

    // Continuous longitudinal wooden stringers beneath the inner rail catwalk (and outer deck outside gaps)
    const railCenterD = railSide * (hw - 1.35);
    for (const rOff of [-railGaugeHalf, railGaugeHalf]) {
      const rf = makeFrame(s, railCenterD + rOff, 0.03);
      railParts.push(new THREE.BoxGeometry(0.11, 0.09, plankPitch + 0.06).applyMatrix4(rf));
    }
    // Inner & outer stringers + low outer safety curb (broken at gaps)
    const innerStr = makeFrame(s, railCenterD, -0.34);
    bentParts.push(new THREE.BoxGeometry(0.32, 0.34, plankPitch + 0.08).applyMatrix4(innerStr));
    if (!activeGap) {
      const outerStr = makeFrame(s, -railSide * (hw - 0.65), -0.34);
      bentParts.push(new THREE.BoxGeometry(0.34, 0.36, plankPitch + 0.08).applyMatrix4(outerStr));
      const curb = makeFrame(s, -railSide * (hw - 0.12), 0.18);
      bentParts.push(new THREE.BoxGeometry(0.24, 0.26, plankPitch + 0.05).applyMatrix4(curb));
    }
  }

  // 2. Deep cross-braced timber bents plunging 22m down the gorge face every 9m + warning lanterns
  let bentIdx = 0;
  for (let s = trestle.sStart + 3; s <= trestle.sEnd - 2; s += 9.0) {
    const ps = path.samplePath(s, 'main');
    const hw = ps.halfWidth;
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
    const baseFrame = new THREE.Matrix4().compose(path.toWorld(s, 0, ps.ledgeY), q, one);
    const cliffD = Math.max(hw + 0.8, cliffAt(s, ps.ledgeY - 1.0) + 0.6);
    const outerD = -railSide * (hw - 0.45);
    const innerD = railSide * (hw - 1.35);
    const wallAnchorD = railSide * cliffD;

    // Transverse cap beam cantilevered from cliff face out to gorge edge
    const capSpan = Math.abs(wallAnchorD - outerD) + 0.6;
    const capMid = (wallAnchorD + outerD) * 0.5;
    bentParts.push(new THREE.BoxGeometry(capSpan, 0.42, 0.42).translate(capMid, -0.52, 0).applyMatrix4(baseFrame));

    // Plunging stilts & diagonal X-bracing
    const legH = 22.0;
    const outerLegX = outerD;
    const midLegX = (innerD + outerD) * 0.5;
    bentParts.push(new THREE.BoxGeometry(0.38, legH, 0.38).translate(outerLegX, -0.5 - legH * 0.5, 0).applyMatrix4(baseFrame));
    bentParts.push(new THREE.BoxGeometry(0.34, legH * 0.72, 0.34).translate(midLegX, -0.5 - legH * 0.36, 0).applyMatrix4(baseFrame));

    // Angled knee brace thrusting from lower outer leg back into the cliff wall
    const braceLen = Math.hypot(Math.abs(wallAnchorD - outerLegX), 7.5);
    const braceAngle = Math.atan2(7.5, Math.abs(wallAnchorD - outerLegX)) * -railSide;
    const braceGeo = new THREE.BoxGeometry(braceLen, 0.28, 0.28)
      .rotateZ(braceAngle)
      .translate((wallAnchorD + outerLegX) * 0.5, -4.2, 0)
      .applyMatrix4(baseFrame);
    bentParts.push(braceGeo);

    // Tall warning lantern post on the cliffside rail edge every 2nd bent
    if (bentIdx % 2 === 0) {
      const postX = railSide * (hw + 0.15);
      bentParts.push(new THREE.BoxGeometry(0.18, 3.6, 0.18).translate(postX, 1.6, 0).applyMatrix4(baseFrame));
      bentParts.push(new THREE.BoxGeometry(0.85, 0.12, 0.12).translate(postX - railSide * 0.35, 3.3, 0).applyMatrix4(baseFrame));
      const lampD = postX - railSide * 0.65;
      lampParts.push(new THREE.CylinderGeometry(0.13, 0.11, 0.32, 7).translate(lampD, 3.08, 0).applyMatrix4(baseFrame));

      const halo = new THREE.Sprite(glowMat);
      halo.position.copy(path.toWorld(s, lampD, ps.ledgeY + 3.08));
      halo.scale.setScalar(5.8);
      halo.userData.nonBlocking = true;
      halo.userData.skipFarCascade = true;
      group.add(halo);
      lanternPositions.push(halo.position.clone());
    }
    bentIdx++;
  }

  const addBatch = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast = true, nonBlocking = false) => {
    if (parts.length === 0) return;
    const mesh = new THREE.Mesh(track(mergeGeometries(parts)!), mat);
    parts.forEach((g) => g.dispose());
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (nonBlocking) mesh.userData.nonBlocking = true;
    group.add(mesh);
  };

  addBatch(plankParts, plankMat, true, false);
  addBatch(bentParts, timberMat, true, false);
  addBatch(railParts, railMat, false, true);
  addBatch(lampParts, lampMat, false, true);

  return { group, lanternPositions, dispose: () => disposables.forEach((d) => d.dispose()) };
}
