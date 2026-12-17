import * as THREE from 'three';
import { createFabricWeavePBR, createWoodenCratePBR } from '../entities/EntityMaterials';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonPath } from './CanyonPath';
import type { Stretch } from './RunLayout';

const FLAME_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  // Upright, always turned to the camera
  vec3 centre = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 toCam = normalize(vec3(cameraPosition.x - centre.x, 0.0, cameraPosition.z - centre.z));
  vec3 side = vec3(toCam.z, 0.0, -toCam.x);
  gl_Position = projectionMatrix * viewMatrix * vec4(centre + side * position.x + vec3(0.0, position.y, 0.0), 1.0);
}
`;
const FLAME_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 p = vec2(vUv.x * 2.0 - 1.0, vUv.y);
  float lick = noise(vec2(p.x * 3.0, p.y * 3.5 - uTime * 3.2)) * 0.65 + noise(vec2(p.x * 7.0, p.y * 8.0 - uTime * 6.0)) * 0.35;
  float shape = (1.0 - abs(p.x) * (1.15 + p.y * 1.5)) * (1.0 - p.y * 0.85);
  float heat = smoothstep(0.18, 0.75, shape * (0.55 + lick));
  vec3 col = mix(vec3(1.6, 0.28, 0.03), vec3(3.2, 1.7, 0.45), heat);
  gl_FragColor = vec4(col * heat, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Flickering upright billboard fire shader, shared by campfires and Deep Halls braziers. */
export function createFlameMaterial(uniforms: CanyonShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: FLAME_VERT,
    fragmentShader: FLAME_FRAG,
    uniforms: { uTime: uniforms.uTime },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Soft round glow, warm like a lamp or fire unless told otherwise. */
export function createGlowTexture([red, green, blue]: readonly [number, number, number] = [255, 190, 110]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  // Steep falloff: light thins out fast, with no visible rim
  for (let i = 0; i <= 12; i++) {
    const r = i / 12;
    const cooler = (channel: number, share: number) => Math.round(channel * (1 - share * r));
    gradient.addColorStop(r, `rgba(${red},${cooler(green, 0.42)},${cooler(blue, 0.64)},${((1 - r) ** 3.2).toFixed(4)})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function createWarningTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 112;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#7a5a3c';
  ctx.fillRect(0, 0, 512, 112);
  ctx.strokeStyle = 'rgba(40,24,12,0.5)';
  for (const y of [37, 75]) {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }
  ctx.fillStyle = '#a3200f';
  ctx.font = '900 78px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TURN BACK', 256, 60);
  // Paint runs
  for (let i = 0; i < 14; i++) ctx.fillRect(70 + i * 27, 84, 3, 8 + ((i * 7) % 18));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Ridge tent, open toward the trail (+X), sitting on y = 0. */
function createTentGeometry(): THREE.BufferGeometry {
  const L = 1.5;
  const W = 1.25;
  const H = 1.75;
  const panels: THREE.Vector3[][] = [
    [new THREE.Vector3(-L, 0, -W), new THREE.Vector3(L, 0, -W), new THREE.Vector3(-L, H, 0), new THREE.Vector3(L, H * 0.96, 0)],
    [new THREE.Vector3(L, 0, W), new THREE.Vector3(-L, 0, W), new THREE.Vector3(L, H * 0.96, 0), new THREE.Vector3(-L, H, 0)],
  ];
  const parts = panels.map(([a, b, c, d], side) => {
    const geo = new THREE.PlaneGeometry(1, 1, 8, 6);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      const bottom = a.clone().lerp(b, u);
      const top = c.clone().lerp(d, u);
      const p = bottom.lerp(top, v);
      // Canvas sags between the ridge and the pegs
      const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.14;
      p.y -= sag;
      p.z += (side === 0 ? 1 : -1) * sag * 0.7;
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    return geo;
  });
  const back = new THREE.BufferGeometry();
  back.setAttribute('position', new THREE.Float32BufferAttribute([-L, 0, W, -L, 0, -W, -L, H, 0], 3));
  back.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
  back.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  back.setIndex([0, 1, 2]);
  const merged = mergeGeometries([...parts, back])!;
  merged.computeVertexNormals();
  [...parts, back].forEach((g) => g.dispose());
  return merged;
}

export interface CampBuilder {
  build: (camp: Stretch) => THREE.Group;
  lanternPositions: THREE.Vector3[];
  disposables: { dispose: () => void }[];
}

export function createCampBuilder(path: CanyonPath, uniforms: CanyonShaderUniforms): CampBuilder {
  const disposables: { dispose: () => void }[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const hazed = (mat: THREE.MeshStandardMaterial) => {
    applyCanyonAerialHaze(mat, uniforms);
    return track(mat);
  };

  const canvasPbr = createFabricWeavePBR('#a08d6c', 'rgba(96, 62, 36, 0.30)');
  const cratePbr = createWoodenCratePBR();
  [canvasPbr, cratePbr].forEach((p) =>
    [p.map, p.bumpMap, p.normalMap, p.roughnessMap].forEach((tex) => {
      if (!tex.userData?.sharedCached) track(tex);
    })
  );
  const tentMat = hazed(
    new THREE.MeshStandardMaterial({ map: canvasPbr.map, normalMap: canvasPbr.normalMap, roughness: 0.94, side: THREE.DoubleSide })
  );
  const crateMat = hazed(new THREE.MeshStandardMaterial({ map: cratePbr.map, normalMap: cratePbr.normalMap, roughness: 0.92 }));
  const timberMat = hazed(
    new THREE.MeshStandardMaterial({ map: uniforms.planks.map, normalMap: uniforms.planks.normalMap, color: 0x7a5638, roughness: 0.9 })
  );
  const stoneMat = hazed(new THREE.MeshStandardMaterial({ color: 0x4b423a, roughness: 0.95 }));
  const ropeMat = hazed(new THREE.MeshStandardMaterial({ color: 0x3a2d20, roughness: 0.95 }));
  const signMat = hazed(new THREE.MeshStandardMaterial({ map: track(createWarningTexture()), roughness: 0.86 }));
  const lampMat = hazed(
    new THREE.MeshStandardMaterial({ color: 0xffc66e, emissive: 0xff8424, emissiveIntensity: 2.6, roughness: 0.3 })
  );
  const flameMat = track(
    new THREE.ShaderMaterial({
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      uniforms: { uTime: uniforms.uTime },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const glowMat = track(
    new THREE.SpriteMaterial({ map: track(createGlowTexture()), blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55 })
  );

  const tentGeo = track(createTentGeometry());
  const crateGeo = track(new THREE.BoxGeometry(0.8, 0.64, 0.74));
  const postGeo = track(new THREE.CylinderGeometry(0.15, 0.2, 6.6, 7));
  const stoneGeo = track(new THREE.IcosahedronGeometry(0.17, 0));
  const emberLogGeo = track(new THREE.CylinderGeometry(0.06, 0.08, 0.95, 6));
  const flameGeo = track(new THREE.PlaneGeometry(1.15, 1.5).translate(0, 0.72, 0));
  const lampGeo = track(new THREE.SphereGeometry(0.11, 8, 6));

  return {
    disposables,
    lanternPositions,
    build(camp) {
      const rng = new SeededRandom(`${path.seed}-camp-${Math.round(camp.sStart)}`);
      const group = new THREE.Group();
      const wall = path.samplePath((camp.sStart + camp.sEnd) / 2, 'main').wallSide || -1;
      const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow = true) => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        group.add(mesh);
        return mesh;
      };
      const place = (object: THREE.Object3D, s: number, d: number, y: number) => {
        object.position.copy(path.toWorld(s, d, path.samplePath(s, 'main').ledgeY + y));
      };
      const yawAt = (s: number) => {
        const { tangent2D } = path.samplePath(s, 'main');
        return Math.atan2(-tangent2D.x, -tangent2D.z);
      };
      // Keep tents & fire tucked cleanly onto the outer camp apron so riders never clip through them
      const toeD = (s: number, inset: number) => wall * (path.samplePath(s, 'main').halfWidth + 0.55 - inset);

      // Gate with a warning nailed up (gorge-side post stays safely inside the solid outer lip!)
      const gateS = camp.sStart;
      const gate = path.samplePath(gateS, 'main');
      const half = gate.halfWidth - (path.isCircuit ? 0.15 : -0.25);
      for (const side of [-1, 1]) place(add(postGeo, timberMat), gateS, side * half, 2.5);
      const beam = add(track(new THREE.BoxGeometry(half * 2 + 1.4, 0.34, 0.34)), timberMat);
      place(beam, gateS, 0, 5.4);
      beam.rotation.y = yawAt(gateS);
      const sign = add(track(new THREE.BoxGeometry(4.4, 0.96, 0.1)), signMat);
      place(sign, gateS, 0, 4.65);
      sign.rotation.set(0, yawAt(gateS), 0.045, 'YXZ');

      const spacing = (camp.sEnd - camp.sStart - 24) / 3;
      for (let i = 0; i < 3; i++) {
        const s = camp.sStart + 14 + i * spacing + rng.range(-2, 2);
        const tent = add(tentGeo, tentMat);
        place(tent, s, toeD(s, 0.15), 0);
        // The opening faces the trail
        tent.rotation.y = yawAt(s) + (wall === -1 ? 0 : Math.PI) + rng.range(-0.35, 0.35);
        tent.scale.setScalar(rng.range(1, 1.25));

        const crateS = s + rng.range(3.4, 4.6);
        for (let c = 0; c < 3; c++) {
          const crate = add(crateGeo, crateMat);
          place(crate, crateS + (c === 2 ? 0.1 : c * 0.95), toeD(crateS, 0.2 - rng.range(0, 0.3)), c === 2 ? 0.95 : 0.32);
          crate.rotation.y = yawAt(crateS) + rng.range(-0.4, 0.4);
        }
      }

      // Campfire
      const fireS = camp.sStart + 14 + spacing * 0.55;
      const fireD = toeD(fireS, 0.9);
      for (let i = 0; i < 9; i++) {
        const angle = (i / 9) * Math.PI * 2;
        const stone = add(stoneGeo, stoneMat);
        place(stone, fireS + Math.sin(angle) * 0.62, fireD + Math.cos(angle) * 0.62, 0.08);
        stone.rotation.set(i, i * 2.3, i * 0.7);
        stone.scale.setScalar(rng.range(0.8, 1.35));
      }
      for (let i = 0; i < 4; i++) {
        const log = add(emberLogGeo, timberMat);
        place(log, fireS, fireD, 0.2);
        log.rotation.set(1.15, (i / 4) * Math.PI * 2, 0, 'YXZ');
      }
      const flame = add(flameGeo, flameMat, false);
      flame.receiveShadow = false;
      flame.userData.nonBlocking = true;
      flame.userData.skipFarCascade = true;
      flame.frustumCulled = false;
      place(flame, fireS, fireD, 0.1);
      const fireGlow = new THREE.Sprite(glowMat);
      fireGlow.scale.setScalar(6.5);
      fireGlow.userData.nonBlocking = true;
      fireGlow.userData.skipFarCascade = true;
      place(fireGlow, fireS, fireD, 0.9);
      group.add(fireGlow);
      lanternPositions.push(fireGlow.position.clone());

      // Lamps strung across the trail
      for (const t of [0.34, 0.72]) {
        const s = camp.sStart + (camp.sEnd - camp.sStart) * t;
        const reach = path.samplePath(s, 'main').halfWidth + 0.2;
        for (const side of [-1, 1]) place(add(postGeo, timberMat), s, side * reach, 2.1);
        const rope = Array.from({ length: 13 }, (_, i) => {
          const u = (i / 12) * 2 - 1;
          return path.toWorld(s, u * reach, path.samplePath(s, 'main').ledgeY + 4.5 + u * u * 0.75);
        });
        add(track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rope), 24, 0.025, 4)), ropeMat, false);
        for (const i of [2, 4, 6, 8, 10]) {
          const lamp = add(lampGeo, lampMat, false);
          lamp.position.copy(rope[i]).y -= 0.14;
          const glow = new THREE.Sprite(glowMat);
          glow.scale.setScalar(1.5);
          glow.position.copy(lamp.position);
          glow.userData.nonBlocking = true;
          glow.userData.skipFarCascade = true;
          group.add(glow);
          if (i === 6) lanternPositions.push(lamp.position.clone());
        }
      }
      return group;
    },
  };
}
