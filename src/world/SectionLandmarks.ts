import * as THREE from 'three';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createCampBuilder } from './BanditCamp';
import { createArrowBoardTexture } from './TurnSigns';
import type { CanyonPath } from './CanyonPath';
import type { CliffProbe } from './CliffProbe';
import { buildBoreFloorGeometry, buildRoofGeometry } from './RockTunnel';
import { createRoofDresser } from './RoofDressing';
import { buildMoriaHall } from './MoriaHallBuilder';
import { buildQuarryLandmarks } from './QuarryProps';
import { buildStuntStructures } from './StuntBuilder';
import { buildThermalVents } from './ThermalVents';
import { buildTrestle } from './TrestleBuilder';
import { buildWaterfall, createWaterMaterials } from './Waterfall';
import type { SolidStructureColliderData } from './WorldObstacles';

export interface SectionLandmarksRig {
  /** Everything here hides itself when far away and blocks bullets. */
  structures: SolidStructureColliderData[];
  /** Roofed sections + roof-anchored props, hidden while a camera looks down or in from outside. */
  roofs: THREE.Object3D[];
  /** Carved cliff-bore tunnel shells that seal terrain apertures (kept visible in Top/Side gameplay cameras; toggleable in FreeCam). */
  boreRoofs: THREE.Object3D[];
  /** Tunnel lamps, hall braziers, trestle lanterns, glowing cave crystals, and bandit campfires for pooled point lights. */
  lanternPositions: THREE.Vector3[];
  /** Advances animated landmarks (e.g. Boiling Basin thermal steam plumes). */
  update: (time: number) => void;
  /** Toggles visibility of a destructible Powder Quarry barricade when breached by TNT barrels. */
  setBarricadeBreached: (id: number, breached: boolean) => void;
  /** Restores all destructible barricades on run restart. */
  resetBarricades: () => void;
  dispose: () => void;
}

/** The big set pieces that make a section recognisable: tunnels & caves, waterfalls and camps. */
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
  const boreRoofs: THREE.Object3D[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const standardTunnels = tunnels.filter((z) => z.style !== 'hall');
  if (standardTunnels.length > 0) {
    const dresser = track(createRoofDresser(path, uniforms, cliffAt));
    for (const zone of standardTunnels) {
      const group = new THREE.Group();
      const roofGroup = new THREE.Group();
      const roof = new THREE.Mesh(track(buildRoofGeometry(path, zone)), rockMaterial);
      roof.castShadow = true;
      roof.receiveShadow = true;
      roofGroup.add(roof);
      const isCarvedBore =
        zone.style === 'bore' || (path.isCircuit && zone.style === 'bore_gallery');
      if (isCarvedBore) {
        const floor = new THREE.Mesh(track(buildBoreFloorGeometry(path, zone)), rockMaterial);
        floor.receiveShadow = true;
        floor.castShadow = false;
        group.add(floor);
      }
      group.add(roofGroup);
      if (isCarvedBore) {
        boreRoofs.push(roofGroup);
      } else {
        roofs.push(roofGroup);
      }
      dresser.dress(zone, group, roofGroup);
      structures.push({ sStart: zone.sStart - 4, sEnd: zone.sEnd + 4, object: group });
    }
    lanternPositions.push(...dresser.lanternPositions);
  }

  for (const hall of path.layout.halls) {
    const built = buildMoriaHall(path, hall, rockMaterial, uniforms);
    disposables.push(built);
    roofs.push(built.roofGroup);
    lanternPositions.push(...built.lanternPositions);
    structures.push({ sStart: hall.sStart - 10, sEnd: hall.sEnd + 10, object: built.group });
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
    lanternPositions.push(...builder.lanternPositions);
  }

  for (const trestle of path.layout.trestles) {
    const built = buildTrestle(path, trestle, uniforms, cliffAt);
    disposables.push(built);
    lanternPositions.push(...built.lanternPositions);
    structures.push({ sStart: trestle.sStart - 6, sEnd: trestle.sEnd + 6, object: built.group });
  }

  const ventsRig = buildThermalVents(path, uniforms);
  disposables.push(ventsRig);
  structures.push(...ventsRig.structures);
  lanternPositions.push(...ventsRig.lanternPositions);

  const quarryRig = buildQuarryLandmarks(path, uniforms);
  disposables.push(quarryRig);
  structures.push(...quarryRig.structures);

  const stuntsRig = buildStuntStructures(path, uniforms);
  disposables.push(stuntsRig);
  structures.push(...stuntsRig.structures);
  lanternPositions.push(...stuntsRig.lanternPositions);

  return {
    structures,
    roofs,
    boreRoofs,
    lanternPositions,
    update: (time: number) => ventsRig.update(time),
    setBarricadeBreached: (id: number, breached: boolean) => quarryRig.setBarricadeBreached(id, breached),
    resetBarricades: () => quarryRig.resetBarricades(),
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
