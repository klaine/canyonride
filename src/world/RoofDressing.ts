import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createFlameMaterial, createGlowTexture } from './BanditCamp';
import type { CanyonPath } from './CanyonPath';
import type { CliffProbe } from './CliffProbe';
import { roofHoles } from './RockTunnel';
import type { RoofStyle, RoofZone } from './RunLayout';

/** Distance between lamps along a tunnel wall, crystal clusters in a cave, and ruins in a gallery (m). */
const LAMP_EVERY = 13;
const CRYSTALS_EVERY = 9;
const RUINS_EVERY = 21;

/** Each cave grows one kind of crystal. */
const CRYSTAL_COLORS = [0x3fd9c4, 0x9a6bff, 0xffa63d, 0x58a6ff] as const;

export interface RoofDresser {
  /** Dresses a roof zone. Roof-dependent elements (lamps, high crystals, sun shafts) go in `roofGroup` so Top/Side cams hide them cleanly. */
  dress: (zone: RoofZone, group: THREE.Group, roofGroup: THREE.Group) => void;
  lanternPositions: THREE.Vector3[];
  dispose: () => void;
}

/** What's under the rock: lamps in tunnels, crystals & shafts of light in caves, old ruins in galleries. */
export function createRoofDresser(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  cliffAt: CliffProbe
): RoofDresser {
  const disposables: { dispose: () => void }[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const hazed = (params: THREE.MeshStandardMaterialParameters) => {
    const mat = track(new THREE.MeshStandardMaterial(params));
    applyCanyonAerialHaze(mat, uniforms);
    return mat;
  };
  const glow = (map: THREE.Texture, color: THREE.ColorRepresentation, opacity: number) =>
    track(new THREE.SpriteMaterial({ map, color, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));

  const dressTunnel = (zone: RoofZone, _group: THREE.Group, roofGroup: THREE.Group) => {
    const ironMat = hazed({ color: 0x26211e, roughness: 0.55, metalness: 0.78 });
    const lampMat = hazed({ color: 0xffc66e, emissive: 0xff8424, emissiveIntensity: 4.5, roughness: 0.3 });
    const glowMat = glow(track(createGlowTexture()), 0xffffff, 0.42);
    const ironParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const lampBaseGeo = new THREE.CylinderGeometry(0.1, 0.085, 0.26, 8);
    const capBaseGeo = new THREE.ConeGeometry(0.17, 0.12, 8);
    const up = new THREE.Vector3(0, 1, 0);
    const zoneWall = path.samplePath((zone.sStart + zone.sEnd) / 2, 'main').wallSide || -1;
    for (let s = zone.sStart + 9; s < zone.sEnd - 5; s += LAMP_EVERY) {
      const ps = path.samplePath(s, 'main');
      const wall = zoneWall;
      const lampY = ps.ledgeY + 3.1;
      // Anchor bracket cleanly all the way into the real cliff face instead of floating 1.4m in front of it!
      const cliffD = Math.max(ps.halfWidth + 0.55, cliffAt(s, lampY) + 0.35);
      const hangD = ps.halfWidth - 0.35;
      const bracketLen = Math.max(0.75, cliffD - hangD);
      const lampPos = path.toWorld(s, wall * hangD, lampY);
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const frame = new THREE.Matrix4().compose(
        lampPos,
        new THREE.Quaternion().setFromAxisAngle(up, yaw),
        new THREE.Vector3(1, 1, 1)
      );

      const bracketGeo = new THREE.BoxGeometry(bracketLen, 0.055, 0.055)
        .translate(wall * (bracketLen * 0.5), 0, 0)
        .applyMatrix4(frame);
      const capGeo = capBaseGeo.clone().translate(0, -0.1, 0).applyMatrix4(frame);
      const glassGeo = lampBaseGeo.clone().translate(0, -0.28, 0).applyMatrix4(frame);
      ironParts.push(bracketGeo, capGeo);
      glassParts.push(glassGeo);

      const halo = new THREE.Sprite(glowMat);
      halo.position.copy(lampPos).y -= 0.28;
      halo.scale.setScalar(6);
      halo.userData.skipFarCascade = true;
      halo.userData.nonBlocking = true;
      roofGroup.add(halo);
      lanternPositions.push(halo.position.clone());
    }
    lampBaseGeo.dispose();
    capBaseGeo.dispose();
    if (ironParts.length > 0) {
      const ironMesh = new THREE.Mesh(track(mergeGeometries(ironParts)!), ironMat);
      ironParts.forEach((g) => g.dispose());
      ironMesh.userData.nonBlocking = true;
      roofGroup.add(ironMesh);
    }
    if (glassParts.length > 0) {
      const glassMesh = new THREE.Mesh(track(mergeGeometries(glassParts)!), lampMat);
      glassParts.forEach((g) => g.dispose());
      glassMesh.userData.nonBlocking = true;
      roofGroup.add(glassMesh);
    }
  };

  const dressCave = (zone: RoofZone, group: THREE.Group, roofGroup: THREE.Group) => {
    const rng = new SeededRandom(`${path.seed}-cave-${Math.round(zone.sStart)}`);
    const color = new THREE.Color(rng.pick(CRYSTAL_COLORS));
    const crystalMat = hazed({
      color: color.clone().lerp(new THREE.Color(0xffffff), 0.25),
      emissive: color,
      emissiveIntensity: 0.85,
      roughness: 0.14,
      flatShading: true,
    });
    const glowMat = glow(track(createGlowTexture([255, 255, 255])), color, 0.34);
    // Six-sided & pointed, like quartz
    const outline = [[0, -1], [0.85, -0.95], [1, 0.45], [0, 1]].map(([x, y]) => new THREE.Vector2(x, y));
    const crystalGeo = track(new THREE.LatheGeometry(outline, 6));
    const floorMatrices: THREE.Matrix4[] = [];
    const wallMatrices: THREE.Matrix4[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    for (let s = zone.sStart + 8; s < zone.sEnd - 6; s += rng.range(0.7, 1.3) * CRYSTALS_EVERY) {
      const ps = path.samplePath(s, 'main');
      const wall = ps.wallSide || -1;
      const side = rng.pick([-1, 1] as const);
      const high = rng.chance(0.45);
      const hOff = high ? rng.range(2.4, 5.4) : 0.1;
      const yPos = ps.ledgeY + hOff;
      // Anchor flush onto the actual cliff face on the cliff side, or cave shell wall on the gorge side
      const distFromCenter =
        side === wall
          ? high
            ? Math.max(ps.halfWidth + 0.5, cliffAt(s, yPos) - 0.15)
            : ps.halfWidth + 0.45
          : high
            ? ps.halfWidth + 1.15
            : ps.halfWidth + 0.35;
      const root = path.toWorld(s, side * distFromCenter, yPos);
      const inward = ps.right2D.clone().multiplyScalar(-side);
      const bucket = high ? wallMatrices : floorMatrices;
      for (let i = rng.int(4, 7); i > 0; i--) {
        const aim = up
          .clone()
          .multiplyScalar(high ? 0.35 : 1)
          .addScaledVector(inward, rng.range(0.1, high ? 1 : 0.55))
          .addScaledVector(ps.tangent2D, rng.range(-0.6, 0.6))
          .normalize();
        const length = rng.range(0.35, 1.05);
        const thick = length * rng.range(0.13, 0.22);
        bucket.push(
          new THREE.Matrix4().compose(
            root.clone().addScaledVector(aim, length * 0.6).addScaledVector(ps.tangent2D, rng.range(-0.35, 0.35)),
            new THREE.Quaternion().setFromUnitVectors(up, aim),
            new THREE.Vector3(thick, length, thick)
          )
        );
      }
      const halo = new THREE.Sprite(glowMat);
      halo.scale.setScalar(rng.range(4.5, 6.5));
      halo.position.copy(root).addScaledVector(inward, 0.4).y += 0.5;
      halo.userData.skipFarCascade = true;
      halo.userData.nonBlocking = true;
      (high ? roofGroup : group).add(halo);
      if (rng.chance(0.45)) lanternPositions.push(halo.position.clone());
    }
    const addCrystals = (matrices: THREE.Matrix4[], targetGroup: THREE.Group) => {
      if (matrices.length === 0) return;
      const crystals = new THREE.InstancedMesh(crystalGeo, crystalMat, matrices.length);
      matrices.forEach((m, i) => crystals.setMatrixAt(i, m));
      crystals.computeBoundingSphere();
      crystals.userData.nonBlocking = true;
      disposables.push(crystals);
      targetGroup.add(crystals);
    };
    addCrystals(floorMatrices, group);
    addCrystals(wallMatrices, roofGroup);

    // Daylight falling through the holes in the roof (aligned with skylight opening, reaching floor, cloud-modulated, skipped by far shadow cascade!)
    const { theme } = path;
    const clearFactor = theme.weatherId === 'overcast' || theme.weatherId === 'monsoon' ? 0.25 : 1.0;
    const strength = 0.3 * clearFactor * Math.min(1, theme.sunLightIntensity / 4.1);
    const shaftMat = track(createShaftMaterial(uniforms));
    for (const s of roofHoles(path, zone)) {
      const ps = path.samplePath(s, 'main');
      const wall = ps.wallSide || -1;
      // Cave skylight cutouts span cols 7..10 (biased slightly toward the gorge side of the ceiling)
      const top = path.toWorld(s, -wall * ps.halfWidth * 0.28, ps.ledgeY + 14.5);
      const lean = new THREE.Vector3(-theme.sunDir.x, 0, -theme.sunDir.z).multiplyScalar(
        14.8 / Math.max(0.22, theme.sunDir.y)
      );
      if (lean.length() > ps.halfWidth * 0.95) lean.setLength(ps.halfWidth * 0.95);
      const shaft = new THREE.Mesh(track(createShaftGeometry(top, lean, theme.sunShaftColor, strength)), shaftMat);
      shaft.userData.nonBlocking = true;
      shaft.userData.skipFarCascade = true;
      shaft.renderOrder = 5;
      roofGroup.add(shaft);
    }
  };

  const dressGallery = (zone: RoofZone, group: THREE.Group, _roofGroup: THREE.Group) => {
    const rng = new SeededRandom(`${path.seed}-ruins-${Math.round(zone.sStart)}`);
    const parts: Record<'adobe' | 'dark' | 'wood' | 'pottery', THREE.BufferGeometry[]> = {
      adobe: [],
      dark: [],
      wood: [],
      pottery: [],
    };
    const box = (into: THREE.BufferGeometry[], frame: THREE.Matrix4, size: [number, number, number], at: [number, number, number]) => {
      into.push(new THREE.BoxGeometry(...size).translate(...at).applyMatrix4(frame));
    };
    // Weathered Anasazi terracotta clay jar (olla) silhouette
    const jarOutline = [
      [0.0, 0.0],
      [0.14, 0.02],
      [0.24, 0.18],
      [0.21, 0.36],
      [0.11, 0.44],
      [0.14, 0.50],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const jarBaseGeo = new THREE.LatheGeometry(jarOutline, 8);
    const zoneWall = path.samplePath((zone.sStart + zone.sEnd) / 2, 'main').wallSide || -1;
    for (let s = zone.sStart + 11; s < zone.sEnd - 9; s += rng.range(0.85, 1.15) * RUINS_EVERY) {
      const ps = path.samplePath(s, 'main');
      const wall = zoneWall;
      // Local frame: x along the trail, y up, z out of the cliff toward the rider
      const out = ps.right2D.clone().multiplyScalar(-wall);
      const along = new THREE.Vector3(0, 1, 0).cross(out);
      const frame = new THREE.Matrix4()
        .makeBasis(along, new THREE.Vector3(0, 1, 0), out)
        .setPosition(path.toWorld(s, wall * (ps.halfWidth + 0.65), ps.ledgeY));
      const house = (x: number, y: number, width: number, height: number, depth: number, hasDoor: boolean) => {
        box(parts.adobe, frame, [width, height, depth], [x, y + height / 2 - 0.2, 0]);
        // Stepped masonry parapet corners & weathered adobe buttress piers
        box(parts.adobe, frame, [width * 0.34, rng.range(0.28, 0.65), depth * 0.92], [x + width * rng.range(-0.3, 0.3), y + height, 0]);
        box(parts.adobe, frame, [0.36, height * 0.72, depth * 1.06], [x - width * 0.48, y + height * 0.32, 0.04]);
        box(parts.adobe, frame, [0.36, height * 0.66, depth * 1.06], [x + width * 0.48, y + height * 0.29, 0.04]);
        const front = depth / 2 + 0.014;
        if (hasDoor) {
          const doorX = x + width * rng.range(-0.2, 0.2);
          // Classic Pueblo T-shaped doorway recess + heavy timber lintel + stone threshold sill
          box(parts.dark, frame, [0.64, 1.28, 0.04], [doorX, y + 0.62, front]);
          box(parts.wood, frame, [1.02, 0.14, 0.16], [doorX, y + 1.32, front + 0.02]);
          box(parts.adobe, frame, [0.96, 0.12, 0.20], [doorX, y + 0.02, front + 0.04]);
        } else {
          for (const wx of [-0.27, 0.27]) {
            box(parts.dark, frame, [0.42, 0.48, 0.04], [x + wx * width, y + height * 0.55, front]);
            box(parts.wood, frame, [0.62, 0.08, 0.12], [x + wx * width, y + height * 0.55 + 0.27, front + 0.02]);
          }
        }
        // Exposed cedar roof vigas poking through the adobe wall
        for (let b = -0.38; b <= 0.39; b += 0.19) {
          box(parts.wood, frame, [0.11, 0.11, 0.56], [x + b * width, y + height - 0.42, front + 0.16]);
        }
      };
      const width = rng.range(2.9, 3.9);
      const height = rng.range(2.1, 2.6);
      house(0, 0, width, height, 2.5, true);
      if (rng.chance(0.75)) {
        house(rng.range(-0.4, 0.4), height - 0.1, width * 0.66, rng.range(1.5, 1.9), 1.7, false);
        // Classic leaning wooden Pueblo roof ladder climbing to the second story!
        const ladX = width * 0.24;
        const ladH = height + 0.75;
        const ladMat = new THREE.Matrix4()
          .makeRotationX(-0.24)
          .premultiply(new THREE.Matrix4().makeTranslation(ladX, ladH * 0.45, 1.55))
          .premultiply(frame);
        for (const px of [-0.22, 0.22]) {
          parts.wood.push(new THREE.CylinderGeometry(0.036, 0.042, ladH, 5).translate(px, 0, 0).applyMatrix4(ladMat));
        }
        for (let ry = -ladH * 0.40; ry <= ladH * 0.36; ry += 0.36) {
          parts.wood.push(new THREE.BoxGeometry(0.50, 0.05, 0.05).translate(0, ry, 0).applyMatrix4(ladMat));
        }
      }
      if (rng.chance(0.6)) house(width * 0.5 + 1.15, 0, 2.2, rng.range(1.3, 1.8), 2.1, false);
      // Clustered terracotta clay storage jars resting by the doorway apron
      for (let j = 0; j < 2; j++) {
        const jScale = rng.range(0.85, 1.35);
        const jMat = new THREE.Matrix4()
          .makeScale(jScale, jScale * rng.range(0.9, 1.15), jScale)
          .premultiply(new THREE.Matrix4().makeTranslation(-width * 0.35 + j * 0.42, -0.05, 1.48 + j * 0.16))
          .premultiply(frame);
        parts.pottery.push(jarBaseGeo.clone().applyMatrix4(jMat));
      }
    }
    jarBaseGeo.dispose();
    const stone = path.theme.groundBounceColor.clone().lerp(new THREE.Color(0.72, 0.55, 0.38), 0.6);
    const materials = {
      // Sandstone blocks & mud with full PBR normal/roughness relief
      adobe: hazed({
        map: uniforms.uCliffDiff.value,
        normalMap: uniforms.uCliffNor.value,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: uniforms.uCliffArm.value,
        color: stone.multiplyScalar(1.5),
        roughness: 0.96,
      }),
      dark: hazed({ color: 0x0c0806, roughness: 1 }),
      wood: hazed({ map: uniforms.planks.map, normalMap: uniforms.planks.normalMap, color: 0x5c412e, roughness: 0.92 }),
      pottery: hazed({ color: 0x9c4d30, roughness: 0.82 }),
    };
    for (const kind of ['adobe', 'dark', 'wood', 'pottery'] as const) {
      if (parts[kind].length === 0) continue;
      const mesh = new THREE.Mesh(track(mergeGeometries(parts[kind])!), materials[kind]);
      parts[kind].forEach((g) => g.dispose());
      mesh.castShadow = kind !== 'dark';
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  };

  const dressBore = (zone: RoofZone, _group: THREE.Group, roofGroup: THREE.Group) => {
    const branch = zone.branch ?? 'main';
    const isAltCrystal = branch === 'alt';
    const ironMat = hazed({ color: 0x26211e, roughness: 0.55, metalness: 0.78 });
    const timberMat = hazed({
      map: uniforms.planks.map,
      normalMap: uniforms.planks.normalMap,
      color: 0x6b472b,
      roughness: 0.92,
    });
    const lampMat = hazed({
      color: isAltCrystal ? 0x8ef7ec : 0xffc66e,
      emissive: isAltCrystal ? 0x2cd8c5 : 0xff8424,
      emissiveIntensity: 4.4,
      roughness: 0.25,
    });
    const glowMat = glow(track(createGlowTexture()), isAltCrystal ? 0x6ef7e8 : 0xffffff, 0.44);
    const ironParts: THREE.BufferGeometry[] = [];
    const timberParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const lampBaseGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.28, 8);
    const up = new THREE.Vector3(0, 1, 0);

    for (let s = zone.sStart + 8; s < zone.sEnd - 6; s += 13) {
      const ps = path.samplePath(s, branch);
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

      // Heavy frontier mine-shoring timber arch ribs with 45-deg knee braces & bolted iron gusset plates
      const ribH = 6.2;
      const ribHalf = ps.halfWidth + 0.12;
      for (const side of [-1, 1]) {
        const postPos = path.toWorld(s, side * ribHalf, ps.ledgeY + ribH * 0.5, branch);
        const postM = new THREE.Matrix4().compose(postPos, q, new THREE.Vector3(1, 1, 1));
        timberParts.push(new THREE.BoxGeometry(0.32, ribH, 0.32).applyMatrix4(postM));

        // 45-deg timber knee brace locking vertical post into overhead cap beam
        const bracePos = path.toWorld(s, side * (ribHalf - 0.52), ps.ledgeY + ribH - 0.56, branch);
        const braceQ = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), side * 0.785));
        const braceM = new THREE.Matrix4().compose(bracePos, braceQ, new THREE.Vector3(1, 1, 1));
        timberParts.push(new THREE.BoxGeometry(0.22, 1.48, 0.22).applyMatrix4(braceM));

        // Bolted iron corner bracket plate at post-header joint
        const platePos = path.toWorld(s, side * (ribHalf - 0.18), ps.ledgeY + ribH + 0.04, branch);
        const plateM = new THREE.Matrix4().compose(platePos, q, new THREE.Vector3(1, 1, 1));
        ironParts.push(new THREE.BoxGeometry(0.46, 0.42, 0.38).applyMatrix4(plateM));
      }
      const headerPos = path.toWorld(s, 0, ps.ledgeY + ribH + 0.1, branch);
      const headerM = new THREE.Matrix4().compose(headerPos, q, new THREE.Vector3(1, 1, 1));
      timberParts.push(new THREE.BoxGeometry(ribHalf * 2 + 0.5, 0.36, 0.36).applyMatrix4(headerM));

      // Hanging glowing mine lantern (strictly on solid cliff wall inside bore_gallery so it never floats in open windows!)
      const zoneWall = path.samplePath((zone.sStart + zone.sEnd) / 2, branch).wallSide || -1;
      const side = zone.style === 'bore_gallery' ? zoneWall : Math.round(s / 13) % 2 === 0 ? -1 : 1;
      const lampPos = path.toWorld(s, side * (ps.halfWidth - 0.3), ps.ledgeY + 3.4, branch);
      const lampM = new THREE.Matrix4().compose(lampPos, q, new THREE.Vector3(1, 1, 1));
      ironParts.push(new THREE.BoxGeometry(0.55, 0.06, 0.06).translate(side * 0.28, 0, 0).applyMatrix4(lampM));
      glassParts.push(lampBaseGeo.clone().translate(0, -0.22, 0).applyMatrix4(lampM));

      const halo = new THREE.Sprite(glowMat);
      halo.position.copy(lampPos).y -= 0.22;
      halo.scale.setScalar(6.2);
      halo.userData.skipFarCascade = true;
      halo.userData.nonBlocking = true;
      roofGroup.add(halo);
      lanternPositions.push(halo.position.clone());
    }
    lampBaseGeo.dispose();

    if (timberParts.length > 0) {
      const m = new THREE.Mesh(track(mergeGeometries(timberParts)!), timberMat);
      timberParts.forEach((g) => g.dispose());
      m.userData.nonBlocking = true;
      roofGroup.add(m);
    }
    if (ironParts.length > 0) {
      const m = new THREE.Mesh(track(mergeGeometries(ironParts)!), ironMat);
      ironParts.forEach((g) => g.dispose());
      m.userData.nonBlocking = true;
      roofGroup.add(m);
    }
    if (glassParts.length > 0) {
      const m = new THREE.Mesh(track(mergeGeometries(glassParts)!), lampMat);
      glassParts.forEach((g) => g.dispose());
      m.userData.nonBlocking = true;
      roofGroup.add(m);
    }
  };

  const dressHall = (zone: RoofZone, group: THREE.Group, roofGroup: THREE.Group) => {
    const rng = new SeededRandom(`${path.seed}-hall-${Math.round(zone.sStart)}`);
    const baseStone = path.theme.groundBounceColor.clone().lerp(new THREE.Color(0.28, 0.28, 0.31), 0.72);
    const stoneMat = hazed({
      map: uniforms.uCliffDiff.value,
      normalMap: uniforms.uCliffNor.value,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: uniforms.uCliffArm.value,
      color: baseStone.clone().multiplyScalar(1.35),
      roughness: 0.88,
    });
    const darkStoneMat = hazed({
      map: uniforms.uCliffDiff.value,
      normalMap: uniforms.uCliffNor.value,
      normalScale: new THREE.Vector2(0.8, 0.8),
      color: baseStone.clone().multiplyScalar(0.88),
      roughness: 0.92,
    });
    const ironMat = hazed({ color: 0x221d1a, roughness: 0.5, metalness: 0.82 });
    const emberMat = hazed({ color: 0xff9a38, emissive: 0xff6814, emissiveIntensity: 3.8, roughness: 0.4 });
    const flameMat = track(createFlameMaterial(uniforms));
    const glowMat = glow(track(createGlowTexture([255, 175, 85])), 0xffb866, 0.52);

    const floorStoneParts: THREE.BufferGeometry[] = [];
    const roofStoneParts: THREE.BufferGeometry[] = [];
    const trimStoneParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];
    const emberParts: THREE.BufferGeometry[] = [];
    const flameGeo = track(new THREE.PlaneGeometry(1.15, 1.85).translate(0, 0.85, 0));
    const up = new THREE.Vector3(0, 1, 0);

    const addBox = (
      bucket: THREE.BufferGeometry[],
      frame: THREE.Matrix4,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number
    ) => {
      bucket.push(new THREE.BoxGeometry(w, h, d).translate(x, y, z).applyMatrix4(frame));
    };

    // 1. Monumental carved Moria-style entry & exit stone portal gates framing the chamber mouths
    for (const sGate of [zone.sStart + 1.0, zone.sEnd - 1.0]) {
      const ps = path.samplePath(sGate, 'main');
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const gateFrame = new THREE.Matrix4().compose(
        path.toWorld(sGate, 0, ps.ledgeY),
        new THREE.Quaternion().setFromAxisAngle(up, yaw),
        new THREE.Vector3(1, 1, 1)
      );
      const span = ps.halfWidth + 0.5;
      // Towering stepped gate piers
      for (const side of [-1, 1]) {
        addBox(floorStoneParts, gateFrame, 2.4, 18.0, 2.8, side * (span + 0.8), 8.5, 0);
        addBox(trimStoneParts, gateFrame, 2.9, 1.5, 3.3, side * (span + 0.8), 0.75, 0);
        addBox(trimStoneParts, gateFrame, 2.8, 1.4, 3.2, side * (span + 0.8), 16.5, 0);
      }
      // Massive stepped overhead lintel & central keystone
      addBox(roofStoneParts, gateFrame, span * 2 + 4.4, 2.8, 3.0, 0, 18.2, 0);
      addBox(trimStoneParts, gateFrame, span * 2 + 2.8, 1.1, 3.4, 0, 16.6, 0);
      addBox(trimStoneParts, gateFrame, 2.2, 2.6, 3.6, 0, 17.5, 0);
    }

    // 2. Colossal stone colonnade pillars matching every 'pillar' hazard 1:1 + vaulted ceiling arch-ribs + fire braziers
    const pillars = path.layout.hazards.filter(
      (h) => h.kind === 'pillar' && h.s >= zone.sStart - 2 && h.s <= zone.sEnd + 2
    );
    const seenRibs = new Set<number>();
    let brazierIdx = 0;
    for (const p of pillars) {
      const ps = path.samplePath(p.s, 'main');
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
      const pPos = path.toWorld(p.s, p.d, ps.ledgeY);
      const pFrame = new THREE.Matrix4().compose(pPos, q, new THREE.Vector3(1, 1, 1));

      // Lower column + stepped dwarf-stone plinth (stays visible in Top/Side cameras as solid landmark!)
      addBox(trimStoneParts, pFrame, 2.05, 0.9, 2.05, 0, 0.35, 0);
      addBox(trimStoneParts, pFrame, 1.78, 0.55, 1.78, 0, 1.05, 0);
      addBox(floorStoneParts, pFrame, 1.42, 6.2, 1.42, 0, 4.1, 0);
      // Chamfered buttress ribs along the pillar faces
      addBox(trimStoneParts, pFrame, 1.62, 5.6, 0.44, 0, 4.1, 0);
      addBox(trimStoneParts, pFrame, 0.44, 5.6, 1.62, 0, 4.1, 0);

      // Upper soaring shaft + flared stepped capital (in roofGroup so Top/Side camera hides ceiling cleanly)
      addBox(roofStoneParts, pFrame, 1.42, 14.5, 1.42, 0, 14.3, 0);
      addBox(trimStoneParts, pFrame, 1.88, 0.85, 1.88, 0, 19.8, 0);
      addBox(trimStoneParts, pFrame, 2.45, 1.15, 2.45, 0, 20.8, 0);

      // Transverse stone arch-rib spanning the vaulted ceiling once per pillar pair
      const ribKey = Math.round(p.s);
      if (!seenRibs.has(ribKey)) {
        seenRibs.add(ribKey);
        const ribFrame = new THREE.Matrix4().compose(path.toWorld(p.s, 0, ps.ledgeY), q, new THREE.Vector3(1, 1, 1));
        const fullW = ps.halfWidth * 2 + 2.4;
        addBox(roofStoneParts, ribFrame, fullW, 1.35, 1.35, 0, 21.6, 0);
        // Side-aisle lintels & stepped corbels
        for (const side of [-1, 1]) {
          addBox(trimStoneParts, ribFrame, 3.2, 1.2, 1.1, side * (ps.halfWidth - 1.2), 18.6, 0);
        }
      }

      // Wrought-iron fire brazier mounted on the nave-facing plinth of alternating columns
      const innerDir = p.d > 0 ? -1 : 1;
      if (brazierIdx % 2 === (p.d > 0 ? 0 : 1)) {
        const bx = innerDir * 1.12;
        const by = 2.15;
        addBox(ironParts, pFrame, 0.65, 0.12, 0.14, innerDir * 0.72, by - 0.32, 0);
        ironParts.push(new THREE.CylinderGeometry(0.46, 0.24, 0.36, 7).translate(bx, by, 0).applyMatrix4(pFrame));
        emberParts.push(new THREE.CylinderGeometry(0.36, 0.30, 0.12, 7).translate(bx, by + 0.16, 0).applyMatrix4(pFrame));

        const worldFire = path.toWorld(p.s, p.d + bx, ps.ledgeY + by + 0.14);
        const flame = new THREE.Mesh(flameGeo, flameMat);
        flame.position.copy(worldFire);
        flame.userData.nonBlocking = true;
        flame.userData.skipFarCascade = true;
        flame.renderOrder = 4;
        group.add(flame);

        const halo = new THREE.Sprite(glowMat);
        halo.position.copy(worldFire).y += 0.65;
        halo.scale.setScalar(8.5);
        halo.userData.nonBlocking = true;
        halo.userData.skipFarCascade = true;
        group.add(halo);
        lanternPositions.push(halo.position.clone());
      }
      brazierIdx++;
    }

    // 3. Tall dusty sun-shafts falling 22m through narrow cathedral ceiling fissures into the stone nave
    const { theme } = path;
    const clearFactor = theme.weatherId === 'overcast' || theme.weatherId === 'monsoon' ? 0.28 : 1.0;
    const strength = 0.34 * clearFactor * Math.min(1, theme.sunLightIntensity / 4.1);
    const shaftMat = track(createShaftMaterial(uniforms));
    for (const s of roofHoles(path, zone)) {
      const ps = path.samplePath(s, 'main');
      const top = path.toWorld(s, rng.range(-0.6, 0.6), ps.ledgeY + 22.8);
      const lean = new THREE.Vector3(-theme.sunDir.x, 0, -theme.sunDir.z).multiplyScalar(
        22.5 / Math.max(0.24, theme.sunDir.y)
      );
      if (lean.length() > ps.halfWidth * 0.65) lean.setLength(ps.halfWidth * 0.65);
      const shaft = new THREE.Mesh(track(createShaftGeometry(top, lean, theme.sunShaftColor, strength, 23.2)), shaftMat);
      shaft.userData.nonBlocking = true;
      shaft.userData.skipFarCascade = true;
      shaft.renderOrder = 5;
      roofGroup.add(shaft);
    }

    const emit = (parts: THREE.BufferGeometry[], mat: THREE.Material, target: THREE.Group, cast = true) => {
      if (parts.length === 0) return;
      const mesh = new THREE.Mesh(track(mergeGeometries(parts)!), mat);
      parts.forEach((g) => g.dispose());
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      target.add(mesh);
    };
    emit(floorStoneParts, stoneMat, group, true);
    emit(roofStoneParts, stoneMat, roofGroup, true);
    emit(trimStoneParts, darkStoneMat, group, true);
    emit(ironParts, ironMat, group, false);
    emit(emberParts, emberMat, group, false);
  };

  const dressSlot = (zone: RoofZone, _group: THREE.Group, roofGroup: THREE.Group) => {
    const rng = new SeededRandom(`${path.seed}-slot-${Math.round(zone.sStart)}`);
    const { theme } = path;
    const clearFactor = theme.weatherId === 'overcast' || theme.weatherId === 'monsoon' ? 0.25 : 1.0;
    const strength = 0.28 * clearFactor * Math.min(1, theme.sunLightIntensity / 4.1);
    const shaftMat = track(createShaftMaterial(uniforms));

    // Dramatic chockstone boulders wedged tightly inside the narrow overhead sky slit between both overhanging walls
    const chockColor = theme.groundBounceColor.clone().multiplyScalar(1.65);
    const chockMat = hazed({
      map: uniforms.uCliffDiff.value,
      normalMap: uniforms.uCliffNor.value,
      roughnessMap: uniforms.uCliffArm.value,
      color: chockColor,
      roughness: 0.94,
    });
    const chockParts: THREE.BufferGeometry[] = [];
    const chockSs: number[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    for (let s = zone.sStart + 26; s < zone.sEnd - 22; s += rng.range(36, 52)) {
      chockSs.push(s);
      const ps = path.samplePath(s, 'main');
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const yChock = ps.ledgeY + rng.range(18.0, 19.4);
      const pos = path.toWorld(s, rng.range(-0.25, 0.25), yChock);
      const q = new THREE.Quaternion()
        .setFromAxisAngle(up, yaw)
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rng.range(-0.22, 0.22), rng.range(-0.25, 0.25), rng.range(-0.22, 0.22))));
      // Span well beyond both slit rims (±1.5..2.0m) so each end embeds deeply into the opposing overhanging walls
      const scale = new THREE.Vector3(
        ps.halfWidth * 0.44 + rng.range(0.95, 1.45),
        rng.range(1.35, 1.95),
        rng.range(1.75, 2.55)
      );
      const m = new THREE.Matrix4().compose(pos, q, scale);
      const rock = new THREE.IcosahedronGeometry(1, 1);
      const pAttr = rock.getAttribute('position');
      const phase = rng.range(0, 100);
      for (let i = 0; i < pAttr.count; i++) {
        const vx = pAttr.getX(i);
        const vy = pAttr.getY(i);
        const vz = pAttr.getZ(i);
        const wobble =
          1 +
          0.16 * Math.sin(vx * 3.1 + phase) * Math.cos(vy * 2.7 - phase) +
          0.1 * Math.sin(vz * 4.3 + phase * 0.7);
        pAttr.setXYZ(i, vx * wobble, vy * wobble, vz * wobble);
      }
      rock.applyMatrix4(m);
      rock.computeVertexNormals();
      chockParts.push(rock);
    }

    // Luminous Antelope-style warm sunbeams pouring down through unobstructed stretches of the narrow sky slit
    for (let s = zone.sStart + 18; s < zone.sEnd - 16; s += rng.range(24, 34)) {
      if (chockSs.some((cs) => Math.abs(s - cs) < 8)) continue;
      const ps = path.samplePath(s, 'main');
      const top = path.toWorld(s, rng.range(-0.35, 0.35), ps.ledgeY + 20.6);
      const lean = new THREE.Vector3(-theme.sunDir.x, 0, -theme.sunDir.z).multiplyScalar(
        20.4 / Math.max(0.24, theme.sunDir.y)
      );
      if (lean.length() > ps.halfWidth * 0.72) lean.setLength(ps.halfWidth * 0.72);
      const shaft = new THREE.Mesh(
        track(createShaftGeometry(top, lean, theme.sunShaftColor, strength, 21.0, 1.45)),
        shaftMat
      );
      shaft.userData.nonBlocking = true;
      shaft.userData.skipFarCascade = true;
      shaft.renderOrder = 5;
      roofGroup.add(shaft);
    }
    if (chockParts.length > 0) {
      const mesh = new THREE.Mesh(track(mergeGeometries(chockParts)!), chockMat);
      chockParts.forEach((g) => g.dispose());
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.nonBlocking = true;
      roofGroup.add(mesh);
    }
  };

  const dressers: Record<RoofStyle, (zone: RoofZone, group: THREE.Group, roofGroup: THREE.Group) => void> = {
    tunnel: dressTunnel,
    cave: dressCave,
    gallery: dressGallery,
    bore: dressBore,
    bore_gallery: dressBore,
    hall: dressHall,
    slot: dressSlot,
  };
  return {
    dress: (zone, group, roofGroup) => dressers[zone.style](zone, group, roofGroup),
    lanternPositions,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** An open cone of light, bright at the hole and fading cleanly into the cave or hall floor. */
function createShaftGeometry(
  top: THREE.Vector3,
  lean: THREE.Vector3,
  color: THREE.Color,
  strength: number,
  length = 15.2,
  topRadius = 2.3
): THREE.BufferGeometry {
  const sides = 14;
  const rings = 8;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const radius = topRadius + 1.7 * t;
    const topFade = THREE.MathUtils.smoothstep(t, 0.0, 0.14);
    const light = strength * topFade * (1 - t) ** 1.4;
    for (let k = 0; k <= sides; k++) {
      const angle = (k / sides) * Math.PI * 2;
      positions.push(
        top.x + lean.x * t + Math.cos(angle) * radius,
        top.y - length * t,
        top.z + lean.z * t + Math.sin(angle) * radius
      );
      colors.push(color.r * light, color.g * light, color.b * light);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < sides; k++) {
      const a = r * (sides + 1) + k;
      indices.push(a, a + 1, a + sides + 1, a + 1, a + sides + 2, a + sides + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Additive light that melts away at the silhouette, so the cone reads as dust in a beam rather than a solid. */
function createShaftMaterial(uniforms: CanyonShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uCloudSunScale: uniforms.uCloudSunScale,
    },
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vLight;
      varying vec3 vNormalW;
      varying vec3 vToCamera;
      void main() {
        vLight = color;
        vNormalW = normal;
        vToCamera = cameraPosition - position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uCloudSunScale;
      varying vec3 vLight;
      varying vec3 vNormalW;
      varying vec3 vToCamera;
      void main() {
        float facing = abs(dot(normalize(vNormalW), normalize(vToCamera)));
        // Walking into the beam shouldn't white out the screen
        float nearFade = smoothstep(1.0, 9.0, length(vToCamera));
        float cloudMod = mix(0.35, 1.0, clamp(uCloudSunScale, 0.0, 1.0));
        gl_FragColor = vec4(vLight * facing * facing * nearFade * cloudMod, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
