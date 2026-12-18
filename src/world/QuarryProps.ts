import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createWoodenCratePBR } from '../entities/EntityMaterials';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import type { CanyonPath } from './CanyonPath';
import type { BarricadeDef } from './RunLayout';
import { COLLIDER_OFF } from './WorldObstacles';

export interface QuarryRig {
  structures: { sStart: number; sEnd: number; object: THREE.Group }[];
  /** Individual destructible barricade groups keyed by `BarricadeDef.id`. */
  barricadeGroups: Map<number, THREE.Group>;
  setBarricadeBreached: (id: number, breached: boolean) => void;
  resetBarricades: () => void;
  dispose: () => void;
}

function createBlastSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#e5a922';
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = '#1b1612';
  // Hazard chevrons along top & bottom edges
  for (let x = -32; x < 544; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 24, 0);
    ctx.lineTo(x + 10, 22);
    ctx.lineTo(x - 14, 22);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, 128);
    ctx.lineTo(x + 24, 128);
    ctx.lineTo(x + 38, 106);
    ctx.lineTo(x + 14, 106);
    ctx.closePath();
    ctx.fill();
  }
  ctx.font = '900 58px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SHOOT KEGS', 256, 66);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds Powder Quarry timber headframe arches, stacked stone/crate staging, and destructible
 * timber-and-boulder barricades that shatter open when the rider shoots their rigged TNT kegs.
 */
export function buildQuarryLandmarks(path: CanyonPath, uniforms: CanyonShaderUniforms): QuarryRig {
  const disposables: { dispose: () => void }[] = [];
  const structures: { sStart: number; sEnd: number; object: THREE.Group }[] = [];
  const barricadeGroups = new Map<number, THREE.Group>();
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const hazed = (params: THREE.MeshStandardMaterialParameters) => {
    const mat = track(new THREE.MeshStandardMaterial(params));
    applyCanyonAerialHaze(mat, uniforms);
    return mat;
  };

  const quarrySections = path.layout.sections.filter((sec) => sec.type === 'quarry');
  if (quarrySections.length === 0 && path.layout.barricades.length === 0) {
    return {
      structures,
      barricadeGroups,
      setBarricadeBreached: () => {},
      resetBarricades: () => {},
      dispose: () => {},
    };
  }

  const cratePbr = createWoodenCratePBR();
  [cratePbr.map, cratePbr.normalMap, cratePbr.roughnessMap].forEach((tex) => {
    if (tex && !tex.userData?.sharedCached) track(tex);
  });

  const timberMat = hazed({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    color: 0x6f4d30,
    roughness: 0.92,
  });
  const crateMat = hazed({
    map: cratePbr.map,
    normalMap: cratePbr.normalMap,
    roughness: 0.9,
  });
  const stoneMat = hazed({
    map: uniforms.uCliffDiff.value,
    normalMap: uniforms.uCliffNor.value,
    color: path.theme.groundBounceColor.clone().multiplyScalar(1.7),
    roughness: 0.94,
  });
  const signMat = hazed({ map: track(createBlastSignTexture()), roughness: 0.78 });
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);

  // 1. Heavy timber quarry headframe gantry arches framing each Powder Quarry entrance & exit
  for (const sec of quarrySections) {
    const archGroup = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    for (const sArch of [sec.sStart + 10, sec.sEnd - 10]) {
      const ps = path.samplePath(sArch, 'main');
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const frame = new THREE.Matrix4().compose(
        path.toWorld(sArch, 0, ps.ledgeY),
        new THREE.Quaternion().setFromAxisAngle(up, yaw),
        one
      );
      const span = ps.halfWidth + 0.35;
      for (const side of [-1, 1]) {
        parts.push(new THREE.BoxGeometry(0.45, 7.6, 0.45).translate(side * span, 3.6, 0).applyMatrix4(frame));
        parts.push(
          new THREE.BoxGeometry(2.2, 0.3, 0.3)
            .rotateZ(-side * 0.78)
            .translate(side * (span - 0.8), 6.2, 0)
            .applyMatrix4(frame)
        );
      }
      parts.push(new THREE.BoxGeometry(span * 2 + 1.4, 0.55, 0.5).translate(0, 7.2, 0).applyMatrix4(frame));
      parts.push(new THREE.BoxGeometry(span * 2 + 0.6, 0.28, 0.28).translate(0, 6.2, 0).applyMatrix4(frame));
    }
    const mesh = new THREE.Mesh(track(mergeGeometries(parts)!), timberMat);
    parts.forEach((g) => g.dispose());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    archGroup.add(mesh);
    structures.push({ sStart: sec.sStart, sEnd: sec.sEnd, object: archGroup });
  }

  // 2. Destructible timber-and-rock barricades rigged with TNT barrels
  const buildBarricade = (bar: BarricadeDef) => {
    const outer = new THREE.Group();
    const inner = new THREE.Group();
    outer.add(inner);
    const ps = path.samplePath(bar.s, 'main');
    // Local +Z faces backward toward the incoming rider, local -Z points forward down the trail
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    outer.position.copy(path.toWorld(bar.s, bar.d, ps.ledgeY));
    outer.rotation.y = yaw;

    const fullW = bar.halfSpan * 2;
    const timberParts: THREE.BufferGeometry[] = [];
    const crateParts: THREE.BufferGeometry[] = [];
    const rockParts: THREE.BufferGeometry[] = [];

    // Vertical stakes + angled back-braces + horizontal beams facing incoming rider
    const postCount = 4;
    for (let i = 0; i < postCount; i++) {
      const x = -bar.halfSpan + 0.35 + (i / (postCount - 1)) * (fullW - 0.7);
      timberParts.push(new THREE.BoxGeometry(0.28, bar.height + 0.2, 0.28).translate(x, bar.height * 0.5, 0));
      timberParts.push(new THREE.BoxGeometry(0.22, 1.9, 0.22).rotateX(-0.45).translate(x, 0.8, -0.55));
    }
    for (const h of [0.62, 1.28, 1.92]) {
      timberParts.push(new THREE.BoxGeometry(fullW, 0.32, 0.22).translate(0, h, 0.16));
    }

    // Stacked supply crates & quarried stone blocks wedged behind the barrier (-Z)
    crateParts.push(new THREE.BoxGeometry(1.05, 0.92, 0.95).translate(-bar.halfSpan * 0.48, 0.46, -0.45));
    crateParts.push(new THREE.BoxGeometry(0.92, 0.84, 0.88).translate(bar.halfSpan * 0.44, 0.42, -0.48));
    crateParts.push(new THREE.BoxGeometry(0.84, 0.78, 0.82).translate(-bar.halfSpan * 0.42, 1.28, -0.52));
    rockParts.push(new THREE.DodecahedronGeometry(0.85, 0).scale(1.2, 0.9, 0.95).translate(0.15, 0.65, -0.5));
    rockParts.push(new THREE.DodecahedronGeometry(0.65, 0).scale(1.1, 0.85, 0.9).translate(bar.halfSpan * 0.65, 0.5, -0.22));

    const addPart = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const mesh = new THREE.Mesh(track(mergeGeometries(parts)!), mat);
      parts.forEach((g) => g.dispose());
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      inner.add(mesh);
    };
    addPart(timberParts, timberMat);
    addPart(crateParts, crateMat);
    addPart(rockParts, stoneMat);

    // High-contrast yellow/black warning board facing incoming riders ("SHOOT KEGS")
    const sign = new THREE.Mesh(track(new THREE.BoxGeometry(2.6, 0.65, 0.08)), signMat);
    sign.position.set(0, 1.65, 0.34);
    sign.castShadow = true;
    inner.add(sign);

    // Store `inner` so CanyonGenerator's outer visibility culling never re-shows a breached barricade!
    barricadeGroups.set(bar.id, inner);
    structures.push({ sStart: bar.s - 6, sEnd: bar.s + 6, object: outer });
  };

  for (const bar of path.layout.barricades) buildBarricade(bar);

  return {
    structures,
    barricadeGroups,
    setBarricadeBreached(id: number, breached: boolean) {
      const g = barricadeGroups.get(id);
      if (g) {
        g.visible = !breached;
        g.userData[COLLIDER_OFF] = breached;
      }
    },
    resetBarricades() {
      for (const g of barricadeGroups.values()) {
        g.visible = true;
        g.userData[COLLIDER_OFF] = false;
      }
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
