import * as THREE from 'three';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createCampBuilder, createGlowTexture } from './BanditCamp';
import { createArrowBoardTexture } from './TurnSigns';
import type { CanyonPath } from './CanyonPath';
import type { CliffProbe } from './CliffProbe';
import { buildTunnelGeometry } from './RockTunnel';
import { buildWaterfall, createWaterMaterials } from './Waterfall';
import type { SolidStructureColliderData } from './WorldObstacles';

export interface SectionLandmarksRig {
  /** Everything here hides itself when far away and blocks bullets. */
  structures: SolidStructureColliderData[];
  /** Roofed sections, hidden while a camera looks down or in from outside. */
  roofs: THREE.Object3D[];
  dispose: () => void;
}

/** Distance between lamps along a tunnel wall (m). */
const LAMP_EVERY = 13;

/** The big set pieces that make a section recognisable: tunnels, waterfalls and camps. */
export function buildSectionLandmarks(
  path: CanyonPath,
  rockMaterial: THREE.Material,
  uniforms: CanyonShaderUniforms,
  cliffAt: CliffProbe
): SectionLandmarksRig {
  const { tunnels, fords, camps } = path.layout;
  const disposables: { dispose: () => void }[] = [];
  const structures: SolidStructureColliderData[] = [];
  const roofs: THREE.Object3D[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  if (tunnels.length > 0) {
    const ironMat = track(new THREE.MeshStandardMaterial({ color: 0x26211e, roughness: 0.55, metalness: 0.78 }));
    applyCanyonAerialHaze(ironMat, uniforms);
    const lampMat = track(
      new THREE.MeshStandardMaterial({ color: 0xffc66e, emissive: 0xff8424, emissiveIntensity: 4.5, roughness: 0.3 })
    );
    applyCanyonAerialHaze(lampMat, uniforms);
    const glowMat = track(
      new THREE.SpriteMaterial({
        map: track(createGlowTexture()),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.42,
      })
    );
    const lampGeo = track(new THREE.CylinderGeometry(0.1, 0.085, 0.26, 8));
    const capGeo = track(new THREE.ConeGeometry(0.17, 0.12, 8));
    const bracketGeo = track(new THREE.BoxGeometry(0.75, 0.05, 0.05));

    for (const tunnel of tunnels) {
      const group = new THREE.Group();
      const roof = new THREE.Mesh(track(buildTunnelGeometry(path, tunnel)), rockMaterial);
      roof.castShadow = true;
      roof.receiveShadow = true;
      group.add(roof);
      roofs.push(roof);

      for (let s = tunnel.sStart + 9; s < tunnel.sEnd - 5; s += LAMP_EVERY) {
        const ps = path.samplePath(s, 'main');
        const wall = ps.wallSide || -1;
        const lamp = new THREE.Group();
        const bracket = new THREE.Mesh(bracketGeo, ironMat);
        bracket.position.x = wall * 0.36;
        const cap = new THREE.Mesh(capGeo, ironMat);
        cap.position.y = -0.1;
        const glass = new THREE.Mesh(lampGeo, lampMat);
        glass.position.y = -0.28;
        const glow = new THREE.Sprite(glowMat);
        glow.position.y = -0.28;
        glow.scale.setScalar(6);
        lamp.add(bracket, cap, glass, glow);
        lamp.position.copy(path.toWorld(s, wall * (ps.halfWidth - 0.35), ps.ledgeY + 3.1));
        lamp.rotation.y = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
        group.add(lamp);
      }
      structures.push({ sStart: tunnel.sStart - 4, sEnd: tunnel.sEnd + 4, object: group });
    }
  }

  if (fords.length > 0) {
    const materials = createWaterMaterials(uniforms);
    disposables.push(materials.water, materials.mist);
    for (const ford of fords) {
      const fall = buildWaterfall(path, ford, materials, cliffAt);
      fall.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Points) disposables.push(o.geometry);
      });
      structures.push({ sStart: ford.s - 12, sEnd: ford.s + 12, object: fall });
    }
  }

  const spines = path.layout.hazards.filter((h) => h.kind === 'spine');
  if (spines.length > 0) {
    const timberMat = track(new THREE.MeshStandardMaterial({ color: 0x563620, roughness: 0.9 }));
    applyCanyonAerialHaze(timberMat, uniforms);
    const postGeo = track(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 6));
    const boardGeo = track(new THREE.BoxGeometry(1.5, 0.5, 0.06));
    const board = (text: string, color: string, dir: -1 | 1) => {
      const map = track(createArrowBoardTexture(text, color, dir));
      const mat = track(new THREE.MeshStandardMaterial({ map, roughness: 0.8 }));
      applyCanyonAerialHaze(mat, uniforms);
      return new THREE.Mesh(boardGeo, mat);
    };
    for (const spine of spines) {
      const s = spine.s - spine.length / 2 - 0.6;
      const ps = path.samplePath(s, 'main');
      const wall = ps.wallSide === 1 ? 1 : -1;
      const sign = new THREE.Group();
      const post = new THREE.Mesh(postGeo, timberMat);
      post.position.y = 1.4;
      const risk = board('RISK', '#a5281a', wall === 1 ? -1 : 1);
      risk.position.set(-wall * 0.35, 2.75, 0.09);
      const safe = board('SAFE', '#3f6b3a', wall);
      safe.position.set(wall * 0.35, 2.15, 0.09);
      sign.add(post, risk, safe);
      sign.traverse((o) => (o.castShadow = true));
      sign.position.copy(path.toWorld(s, spine.d, ps.ledgeY));
      sign.rotation.y = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      structures.push({ sStart: s - 3, sEnd: s + 3, object: sign });
    }
  }

  if (camps.length > 0) {
    const builder = createCampBuilder(path, uniforms);
    // Camps keep adding to this list while they are being built
    disposables.push({ dispose: () => builder.disposables.forEach((d) => d.dispose()) });
    for (const camp of camps) structures.push({ sStart: camp.sStart - 2, sEnd: camp.sEnd + 2, object: builder.build(camp) });
  }

  return { structures, roofs, dispose: () => disposables.forEach((d) => d.dispose()) };
}
