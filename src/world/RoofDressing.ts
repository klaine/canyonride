import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createGlowTexture } from './BanditCamp';
import type { CanyonPath } from './CanyonPath';
import { roofHoles } from './RockTunnel';
import type { RoofStyle, RoofZone } from './RunLayout';

/** Distance between lamps along a tunnel wall, crystal clusters in a cave, and ruins in a gallery (m). */
const LAMP_EVERY = 13;
const CRYSTALS_EVERY = 9;
const RUINS_EVERY = 21;

/** Each cave grows one kind of crystal. */
const CRYSTAL_COLORS = [0x3fd9c4, 0x9a6bff, 0xffa63d, 0x58a6ff] as const;

export interface RoofDresser {
  dress: (zone: RoofZone, group: THREE.Group) => void;
  dispose: () => void;
}

/** What's under the rock: lamps in tunnels, crystals & shafts of light in caves, old ruins in galleries. */
export function createRoofDresser(path: CanyonPath, uniforms: CanyonShaderUniforms): RoofDresser {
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
  const glow = (map: THREE.Texture, color: THREE.ColorRepresentation, opacity: number) =>
    track(new THREE.SpriteMaterial({ map, color, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));

  const dressTunnel = (zone: RoofZone, group: THREE.Group) => {
    const ironMat = hazed({ color: 0x26211e, roughness: 0.55, metalness: 0.78 });
    const lampMat = hazed({ color: 0xffc66e, emissive: 0xff8424, emissiveIntensity: 4.5, roughness: 0.3 });
    const glowMat = glow(track(createGlowTexture()), 0xffffff, 0.42);
    const lampGeo = track(new THREE.CylinderGeometry(0.1, 0.085, 0.26, 8));
    const capGeo = track(new THREE.ConeGeometry(0.17, 0.12, 8));
    const bracketGeo = track(new THREE.BoxGeometry(0.75, 0.05, 0.05));
    for (let s = zone.sStart + 9; s < zone.sEnd - 5; s += LAMP_EVERY) {
      const ps = path.samplePath(s, 'main');
      const wall = ps.wallSide || -1;
      const lamp = new THREE.Group();
      const bracket = new THREE.Mesh(bracketGeo, ironMat);
      bracket.position.x = wall * 0.36;
      const cap = new THREE.Mesh(capGeo, ironMat);
      cap.position.y = -0.1;
      const glass = new THREE.Mesh(lampGeo, lampMat);
      glass.position.y = -0.28;
      const halo = new THREE.Sprite(glowMat);
      halo.position.y = -0.28;
      halo.scale.setScalar(6);
      lamp.add(bracket, cap, glass, halo);
      lamp.position.copy(path.toWorld(s, wall * (ps.halfWidth - 0.35), ps.ledgeY + 3.1));
      lamp.rotation.y = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      group.add(lamp);
    }
  };

  const dressCave = (zone: RoofZone, group: THREE.Group) => {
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
    const matrices: THREE.Matrix4[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    for (let s = zone.sStart + 8; s < zone.sEnd - 6; s += rng.range(0.7, 1.3) * CRYSTALS_EVERY) {
      const ps = path.samplePath(s, 'main');
      const side = rng.pick([-1, 1] as const);
      const high = rng.chance(0.45);
      const root = path.toWorld(s, side * (ps.halfWidth + (high ? 0.9 : 0.35)), ps.ledgeY + (high ? rng.range(2.6, 6) : 0.1));
      const inward = ps.right2D.clone().multiplyScalar(-side);
      for (let i = rng.int(4, 7); i > 0; i--) {
        const aim = up
          .clone()
          .multiplyScalar(high ? 0.35 : 1)
          .addScaledVector(inward, rng.range(0.1, high ? 1 : 0.55))
          .addScaledVector(ps.tangent2D, rng.range(-0.6, 0.6))
          .normalize();
        const length = rng.range(0.35, 1.05);
        const thick = length * rng.range(0.13, 0.22);
        matrices.push(
          new THREE.Matrix4().compose(
            root.clone().addScaledVector(aim, length * 0.7).addScaledVector(ps.tangent2D, rng.range(-0.35, 0.35)),
            new THREE.Quaternion().setFromUnitVectors(up, aim),
            new THREE.Vector3(thick, length, thick)
          )
        );
      }
      const halo = new THREE.Sprite(glowMat);
      halo.scale.setScalar(rng.range(4.5, 6.5));
      halo.position.copy(root).addScaledVector(inward, 0.4).y += 0.5;
      group.add(halo);
    }
    const crystals = new THREE.InstancedMesh(crystalGeo, crystalMat, matrices.length);
    matrices.forEach((m, i) => crystals.setMatrixAt(i, m));
    crystals.computeBoundingSphere();
    crystals.userData.nonBlocking = true;
    disposables.push(crystals);
    group.add(crystals);

    // Daylight falling through the holes in the roof, leaning the way the sun does
    const { theme } = path;
    const strength = 0.3 * Math.min(1, theme.sunLightIntensity / 4.1);
    const shaftMat = track(createShaftMaterial());
    for (const s of roofHoles(path, zone)) {
      const ps = path.samplePath(s, 'main');
      const top = path.toWorld(s, 0, ps.ledgeY + 15);
      const lean = new THREE.Vector3(-theme.sunDir.x, 0, -theme.sunDir.z).multiplyScalar(15 / Math.max(0.2, theme.sunDir.y));
      if (lean.length() > 7) lean.setLength(7);
      const shaft = new THREE.Mesh(track(createShaftGeometry(top, lean, theme.sunShaftColor, strength)), shaftMat);
      shaft.userData.nonBlocking = true;
      shaft.renderOrder = 5;
      group.add(shaft);
    }
  };

  const dressGallery = (zone: RoofZone, group: THREE.Group) => {
    const rng = new SeededRandom(`${path.seed}-ruins-${Math.round(zone.sStart)}`);
    const parts: Record<'adobe' | 'dark' | 'wood', THREE.BufferGeometry[]> = { adobe: [], dark: [], wood: [] };
    const box = (into: THREE.BufferGeometry[], frame: THREE.Matrix4, size: [number, number, number], at: [number, number, number]) => {
      into.push(new THREE.BoxGeometry(...size).translate(...at).applyMatrix4(frame));
    };
    for (let s = zone.sStart + 11; s < zone.sEnd - 9; s += rng.range(0.85, 1.15) * RUINS_EVERY) {
      const ps = path.samplePath(s, 'main');
      const wall = ps.wallSide || -1;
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
      // Sandstone blocks & mud. The photo texture is dark, so the tint lifts it
      adobe: hazed({ map: uniforms.uCliffDiff.value, color: stone.multiplyScalar(1.5), roughness: 0.96 }),
      dark: hazed({ color: 0x0c0806, roughness: 1 }),
      wood: hazed({ color: 0x4a3323, roughness: 0.92 }),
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

  const dressers: Record<RoofStyle, (zone: RoofZone, group: THREE.Group) => void> = {
    tunnel: dressTunnel,
    cave: dressCave,
    gallery: dressGallery,
  };
  return {
    dress: (zone, group) => dressers[zone.style](zone, group),
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** An open cone of light, bright at the hole and gone by the time it reaches the floor. */
function createShaftGeometry(top: THREE.Vector3, lean: THREE.Vector3, color: THREE.Color, strength: number): THREE.BufferGeometry {
  const sides = 14;
  const rings = 5;
  const length = 14.5;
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
function createShaftMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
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
      varying vec3 vLight;
      varying vec3 vNormalW;
      varying vec3 vToCamera;
      void main() {
        float facing = abs(dot(normalize(vNormalW), normalize(vToCamera)));
        // Walking into the beam shouldn't white out the screen
        float nearFade = smoothstep(1.0, 9.0, length(vToCamera));
        gl_FragColor = vec4(vLight * facing * facing * nearFade, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
