import * as THREE from 'three';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import type { CanyonPath } from './CanyonPath';
import type { ThermalVentDef } from './RunLayout';

export interface VentState {
  /** 0..1 pre-eruption bubbling/hissing warning before launch. */
  telegraph: number;
  /** 0..1 active vertical steam column intensity (launches bike when > 0.35). */
  erupt: number;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Shared 1:1 deterministic eruption state for both animated plumes and BikePhysics thermal boosts. */
export function evalVentState(vent: ThermalVentDef, time: number): VentState {
  const u = (((time / vent.period) + vent.phase) % 1 + 1) % 1;
  if (u < 0.44) return { telegraph: 0, erupt: 0 };
  if (u < 0.66) {
    return { telegraph: smoothstep(0.44, 0.66, u), erupt: 0 };
  }
  const e = (u - 0.66) / 0.34;
  return { telegraph: 1, erupt: Math.pow(Math.sin(e * Math.PI), 0.65) };
}

const STEAM_VERT = /* glsl */ `
uniform float uTime;
uniform float uErupt;
uniform float uTelegraph;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vToCam;
void main() {
  vUv = uv;
  float h = uv.y;
  float plumeH = 1.6 + uTelegraph * 1.9 + uErupt * 11.8;
  float flare = mix(0.65, 1.55 + uErupt * 0.9, h);
  float sway = sin(uTime * 4.5 + h * 5.0) * 0.16 * h;
  vec3 pos = vec3(position.x * flare + sway, position.y * plumeH, position.z * flare + cos(uTime * 3.8 + h * 4.0) * 0.14 * h);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vToCam = cameraPosition - wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const STEAM_FRAG = /* glsl */ `
uniform float uTime;
uniform float uErupt;
uniform float uTelegraph;
uniform vec3 uSteamColor;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vToCam;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  float scroll = uTime * (1.8 + uErupt * 4.8);
  float n1 = noise(vec2(vUv.x * 6.0, vUv.y * 5.5 - scroll));
  float n2 = noise(vec2(vUv.x * 13.0 + 3.1, vUv.y * 11.0 - scroll * 1.45));
  float wisp = n1 * 0.65 + n2 * 0.35;
  float edge = pow(abs(dot(normalize(vNormalW), normalize(vToCam))), 0.85);
  float vertFade = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
  float strength = 0.12 + uTelegraph * 0.24 + uErupt * 0.62;
  float alpha = clamp(wisp * edge * vertFade * strength, 0.0, 0.85);
  if (alpha < 0.015) discard;
  vec3 tint = mix(vec3(0.86, 0.93, 0.96), uSteamColor, 0.35);
  vec3 col = tint * (0.95 + uErupt * 0.55);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface ThermalVentsRig {
  structures: { sStart: number; sEnd: number; object: THREE.Group }[];
  lanternPositions: THREE.Vector3[];
  update: (time: number) => void;
  dispose: () => void;
}

/**
 * Builds Boiling Basin mineral fumarole chimneys, turquoise-sulfur mineral pools, and animated pressurized
 * steam plumes synchronized 1:1 with BikePhysics' vertical updraft launches.
 */
export function buildThermalVents(path: CanyonPath, uniforms: CanyonShaderUniforms): ThermalVentsRig {
  const disposables: { dispose: () => void }[] = [];
  const structures: { sStart: number; sEnd: number; object: THREE.Group }[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  if (path.layout.vents.length === 0) {
    return { structures, lanternPositions, update: () => {}, dispose: () => {} };
  }

  // Crusty sulfur/travertine fumarole rim collar
  const rimProfile = [
    new THREE.Vector2(0.52, 0.0),
    new THREE.Vector2(0.75, 0.34),
    new THREE.Vector2(1.18, 0.28),
    new THREE.Vector2(1.62, 0.06),
    new THREE.Vector2(1.95, -0.08),
  ];
  const rimGeo = track(new THREE.LatheGeometry(rimProfile, 12));
  const rimMat = track(
    new THREE.MeshStandardMaterial({
      map: uniforms.uCliffDiff.value,
      normalMap: uniforms.uCliffNor.value,
      color: 0xd9c78f,
      roughness: 0.78,
    })
  );
  applyCanyonAerialHaze(rimMat, uniforms);

  const poolGeo = track(new THREE.CircleGeometry(1.15, 14).rotateX(-Math.PI / 2));
  const poolMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3ecfc4,
      emissive: 0x168f88,
      emissiveIntensity: 0.75,
      roughness: 0.14,
      metalness: 0.1,
    })
  );
  applyCanyonAerialHaze(poolMat, uniforms);

  const plumeGeo = track(new THREE.CylinderGeometry(0.85, 0.42, 1.0, 12, 6, true).translate(0, 0.5, 0));
  const steamTint = path.theme.sunShaftColor.clone().lerp(new THREE.Color(0xdaf4ff), 0.72);

  const animated: { vent: ThermalVentDef; mat: THREE.ShaderMaterial; pool: THREE.Mesh }[] = [];

  for (const vent of path.layout.vents) {
    const group = new THREE.Group();
    const ps = path.samplePath(vent.s, 'main');
    const pos = path.toWorld(vent.s, vent.d, ps.ledgeY);
    group.position.copy(pos);

    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.scale.set(vent.radius / 1.8, 1.0, vent.radius / 1.8);
    rim.castShadow = true;
    rim.receiveShadow = true;
    rim.userData.nonBlocking = true;
    group.add(rim);

    const pool = new THREE.Mesh(poolGeo, poolMat);
    pool.position.y = 0.08;
    pool.scale.setScalar(vent.radius / 1.85);
    pool.userData.nonBlocking = true;
    group.add(pool);

    const plumeMat = track(
      new THREE.ShaderMaterial({
        vertexShader: STEAM_VERT,
        fragmentShader: STEAM_FRAG,
        uniforms: {
          uTime: uniforms.uTime,
          uErupt: { value: 0 },
          uTelegraph: { value: 0 },
          uSteamColor: { value: steamTint },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    const plume = new THREE.Mesh(plumeGeo, plumeMat);
    plume.position.y = 0.12;
    plume.scale.set(vent.radius * 0.58, 1, vent.radius * 0.58);
    plume.userData.nonBlocking = true;
    plume.userData.skipFarCascade = true;
    plume.renderOrder = 6;
    group.add(plume);

    animated.push({ vent, mat: plumeMat, pool });
    structures.push({ sStart: vent.s - 10, sEnd: vent.s + 10, object: group });
  }

  return {
    structures,
    lanternPositions,
    update(time: number) {
      for (let i = 0; i < animated.length; i++) {
        const a = animated[i];
        const st = evalVentState(a.vent, time);
        a.mat.uniforms.uTelegraph.value = st.telegraph;
        a.mat.uniforms.uErupt.value = st.erupt;
        a.pool.scale.setScalar((a.vent.radius / 1.85) * (1 + st.telegraph * 0.08 + st.erupt * 0.12));
      }
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
