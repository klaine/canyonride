import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createGlowTexture } from './BanditCamp';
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
    const parts: Record<'adobe' | 'dark' | 'wood', THREE.BufferGeometry[]> = { adobe: [], dark: [], wood: [] };
    const box = (into: THREE.BufferGeometry[], frame: THREE.Matrix4, size: [number, number, number], at: [number, number, number]) => {
      into.push(new THREE.BoxGeometry(...size).translate(...at).applyMatrix4(frame));
    };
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
        // A crumbled corner, so the roofline isn't ruler straight
        box(parts.adobe, frame, [width * 0.34, rng.range(0.25, 0.6), depth * 0.9], [x + width * rng.range(-0.3, 0.3), y + height, 0]);
        const front = depth / 2 + 0.012;
        if (hasDoor) {
          const doorX = x + width * rng.range(-0.2, 0.2);
          box(parts.dark, frame, [0.62, 1.25, 0.03], [doorX, y + 0.62, front]);
          box(parts.wood, frame, [0.95, 0.13, 0.12], [doorX, y + 1.32, front]);
        } else {
          for (const wx of [-0.27, 0.27]) box(parts.dark, frame, [0.4, 0.46, 0.03], [x + wx * width, y + height * 0.55, front]);
        }
        // Roof beams poking out through the wall
        for (let b = -0.38; b <= 0.39; b += 0.19) box(parts.wood, frame, [0.1, 0.1, 0.5], [x + b * width, y + height - 0.42, front + 0.14]);
      };
      const width = rng.range(2.9, 3.9);
      const height = rng.range(2, 2.5);
      house(0, 0, width, height, 2.5, true);
      if (rng.chance(0.75)) house(rng.range(-0.4, 0.4), height - 0.1, width * 0.66, rng.range(1.5, 1.9), 1.7, false);
      if (rng.chance(0.6)) house(width * 0.5 + 1.15, 0, 2.2, rng.range(1.3, 1.8), 2.1, false);
    }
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
    };
    for (const kind of ['adobe', 'dark', 'wood'] as const) {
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
    const timberMat = hazed({ color: 0x5c3c24, roughness: 0.92 });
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

      // Heavy frontier mine-shoring timber arch ribs framing the bore tunnel
      const ribH = 6.2;
      const ribHalf = ps.halfWidth + 0.12;
      for (const side of [-1, 1]) {
        const postPos = path.toWorld(s, side * ribHalf, ps.ledgeY + ribH * 0.5, branch);
        const postM = new THREE.Matrix4().compose(postPos, q, new THREE.Vector3(1, 1, 1));
        timberParts.push(new THREE.BoxGeometry(0.32, ribH, 0.32).applyMatrix4(postM));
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

  const dressers: Record<RoofStyle, (zone: RoofZone, group: THREE.Group, roofGroup: THREE.Group) => void> = {
    tunnel: dressTunnel,
    cave: dressCave,
    gallery: dressGallery,
    bore: dressBore,
    bore_gallery: dressBore,
  };
  return {
    dress: (zone, group, roofGroup) => dressers[zone.style](zone, group, roofGroup),
    lanternPositions,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** An open cone of light, bright at the hole and fading cleanly into the cave floor. */
function createShaftGeometry(top: THREE.Vector3, lean: THREE.Vector3, color: THREE.Color, strength: number): THREE.BufferGeometry {
  const sides = 14;
  const rings = 5;
  const length = 15.2;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const radius = 2.3 + 1.7 * t;
    const light = strength * (1 - t) ** 1.4;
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
