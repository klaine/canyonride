import * as THREE from 'three';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

const FIREBALL_VERT = /* glsl */ `
uniform float uTime;
uniform float uAge;
uniform float uSeed;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vViewDir;
varying vec3 vLocalPos;
varying float vCauli;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);

  float n000 = hash31(i);
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.52;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.08 + vec3(13.1, -7.4, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  // Smooth organic billowing pyro lobes in vertex space (zero spiky polygons); crisp fine turbulence lives in fragment shader
  vec3 flow = vec3(uSeed * 7.3, -uTime * 2.1, uSeed * 4.1);
  float nLow = fbm3(position * 1.55 + flow);
  float cauli = clamp((nLow - 0.5) * 2.35 + 0.5, 0.0, 1.0);
  vCauli = cauli;
  vLocalPos = position;

  float disp = (cauli - 0.42) * (0.34 + uAge * 0.16);
  vec3 displaced = position + normal * disp;

  vec4 wp = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vViewDir = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FIREBALL_FRAG = /* glsl */ `
uniform float uTime;
uniform float uAge; // 0..1 normalized lifetime
uniform float uSeed;
uniform float uHeatBias;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vViewDir;
varying vec3 vLocalPos;
varying float vCauli;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i);
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

void main() {
  // Blend displaced screen-space geometric normal with smooth sphere normal so cauliflower smoke catches light cleanly!
  vec3 gCr = cross(dFdx(vWorldPos), dFdy(vWorldPos));
  float gLen = length(gCr);
  vec3 geoN = gLen > 1e-6 ? (gCr / gLen) : normalize(vNormalW);
  if (dot(geoN, vNormalW) < 0.0) geoN = -geoN;
  vec3 N = normalize(mix(normalize(vNormalW), geoN, 0.52));
  vec3 V = normalize(vViewDir);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 1.35);

  // Fine boiling flame fissures & turbulent oil-smoke texture (3 octaves for crisp pyro detail)
  vec3 q = vLocalPos * 3.8 + vec3(uSeed * 5.7, -uTime * 3.6, uSeed * 9.1);
  float turb1 = noise3(q);
  float turb2 = noise3(q * 2.25 + vec3(4.2, -uTime * 2.4, 1.7));
  float turb3 = noise3(q * 4.7 + vec3(-3.1, -uTime * 3.1, 6.4));
  float detail = turb1 * 0.54 + turb2 * 0.30 + turb3 * 0.16;

  // Fuel-drum pyro heat: fiery core & recessed crevices stay roaring crimson/orange/gold through t=0.65,
  // while raised outer lobes curl into deep charcoal-black oil smoke!
  float creviceFire = pow(clamp(1.0 - vCauli, 0.0, 1.0), 1.15);
  float ageCool = pow(uAge, 1.18) * 0.98;
  float heat = uHeatBias
    + creviceFire * 0.88
    + (detail - 0.42) * 0.72
    - fresnel * 0.46
    - ageCool
    + (1.0 - smoothstep(0.0, 0.24, uAge)) * 0.42;
  heat = clamp(heat, 0.0, 1.38);

  // Linear-HDR pyro palette: true dark charcoal soot -> glowing ember red -> fiery orange -> incandescent gold-white
  vec3 colSoot = vec3(0.010, 0.009, 0.011);
  vec3 colChar = vec3(0.038, 0.015, 0.012);
  vec3 colCrimson = vec3(0.85, 0.085, 0.008);
  vec3 colOrange = vec3(2.25, 0.46, 0.032);
  vec3 colGold = vec3(3.15, 1.48, 0.18);
  vec3 colHot = vec3(3.75, 2.75, 1.20);

  vec3 col = mix(colSoot, colChar, smoothstep(0.08, 0.22, heat));
  col = mix(col, colCrimson, smoothstep(0.20, 0.36, heat));
  col = mix(col, colOrange, smoothstep(0.35, 0.56, heat));
  col = mix(col, colGold, smoothstep(0.55, 0.82, heat));
  col = mix(col, colHot, smoothstep(0.82, 1.15, heat));

  // Subtle cool-charcoal sunlit rim & warm fire belly bounce on dark smoke (kept low in linear space so smoke stays darkly dramatic!)
  float smokeMask = 1.0 - smoothstep(0.20, 0.44, heat);
  float topSun = clamp(N.y * 0.55 + 0.45, 0.0, 1.0);
  float underGlow = clamp(-N.y * 0.65 + 0.35, 0.0, 1.0) * (1.0 - smoothstep(0.30, 0.88, uAge));
  col += vec3(0.032, 0.028, 0.026) * topSun * smokeMask;
  col += vec3(0.26, 0.042, 0.004) * underGlow * smokeMask;

  // Ragged cloudy alpha erosion so outer plumes feather organically into wisps as they rise
  float shred = detail * 0.72 + (1.0 - vCauli) * 0.28;
  float dissolve = smoothstep(uAge * 1.08 - 0.20, uAge * 1.08 + 0.22, shred);
  float edgeMask = smoothstep(0.10, 0.48, ndv + (detail - 0.5) * 0.36);
  float fadeOut = 1.0 - smoothstep(0.60, 1.0, uAge);
  float alpha = clamp(edgeMask * fadeOut * mix(1.0, dissolve, smoothstep(0.26, 0.85, uAge)) * 1.32, 0.0, 0.96);
  if (alpha < 0.02) discard;

  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const FLAME_SPEAR_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPos = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPos = instanceMatrix * mvPos;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPos;
}
`;

const FLAME_SPEAR_FRAG = /* glsl */ `
uniform float uAge;
varying vec2 vUv;

void main() {
  // Cone UV: vUv.y = 0 at wide base, 1 at pointed spear tip
  float core = 1.0 - vUv.y;
  float fade = pow(1.0 - uAge, 1.45);
  vec3 col = mix(vec3(1.6, 0.24, 0.02), vec3(3.1, 1.65, 0.35), pow(core, 1.4));
  float alpha = pow(core, 0.85) * fade * 0.88;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SHOCK_DOME_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vViewDir;
varying vec3 vLocalPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vViewDir = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SHOCK_DOME_FRAG = /* glsl */ `
uniform float uAge;
varying vec3 vNormalW;
varying vec3 vViewDir;
varying vec3 vLocalPos;

void main() {
  float ndv = abs(dot(normalize(vNormalW), normalize(vViewDir)));
  // Razor-sharp transparent Mach condensation shell ONLY along the grazing pressure front
  // so the ferocious orange/black fireball roaring inside stays 100% crystal-clear!
  float razorRim = pow(1.0 - ndv, 5.2);
  float secondaryRim = pow(1.0 - ndv, 2.4) * 0.10;
  float groundCut = smoothstep(-0.28, 0.06, vLocalPos.y);
  float fade = pow(1.0 - uAge, 1.55);

  vec3 hotEdge = vec3(1.85, 1.15, 0.58);
  vec3 vaporEdge = vec3(1.15, 1.02, 0.88);
  vec3 col = mix(hotEdge, vaporEdge, smoothstep(0.08, 0.52, uAge));

  float alpha = (razorRim * 0.78 + secondaryRim) * fade * groundCut;
  if (alpha < 0.005) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const GROUND_RING_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPos = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPos = instanceMatrix * mvPos;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPos;
}
`;

const GROUND_RING_FRAG = /* glsl */ `
uniform float uAge;
uniform float uSeed;
varying vec2 vUv;

float gHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float gNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
    mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec2 d = vUv * 2.0 - 1.0;
  float r = length(d);
  float ang = atan(d.y, d.x);

  // Crisp expanding ground pressure ring with turbulent fiery leading edge & trailing dust echo
  float n = gNoise(vec2(ang * 7.0 + uSeed, r * 10.0 - uAge * 7.0));
  float outerEdge = 0.94 - (1.0 - n) * 0.055;
  float ringThick = mix(0.18, 0.09, uAge);
  float band = smoothstep(outerEdge - ringThick, outerEdge - ringThick * 0.28, r)
             * (1.0 - smoothstep(outerEdge - 0.025, outerEdge + 0.02, r));

  float innerR = outerEdge - ringThick * 1.55;
  float band2 = smoothstep(innerR - 0.08, innerR - 0.015, r)
              * (1.0 - smoothstep(innerR, innerR + 0.04, r)) * 0.42;

  float fade = pow(1.0 - uAge, 1.45);
  vec3 hotEdge = vec3(2.35, 0.88, 0.16);
  vec3 dustEdge = vec3(1.15, 0.82, 0.56);
  vec3 col = mix(hotEdge, dustEdge, smoothstep(0.12, 0.58, uAge));

  float alpha = (band + band2) * fade * (0.72 + n * 0.34);
  if (alpha < 0.008) discard;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.82));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SCORCH_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPos = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPos = instanceMatrix * mvPos;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPos;
}
`;

const SCORCH_FRAG = /* glsl */ `
uniform float uGlow;
uniform float uFade;
uniform float uSeed;
varying vec2 vUv;

float sHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float sNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x),
    mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec2 d = vUv * 2.0 - 1.0;
  float r = length(d);
  float ang = atan(d.y, d.x);
  float rays = sNoise(vec2(ang * 4.0 + uSeed, r * 3.5));
  float jagged = r + (rays - 0.5) * 0.28;

  float sootMask = 1.0 - smoothstep(0.18, 0.92, jagged);
  float emberCracks = smoothstep(0.56, 0.84, sNoise(vUv * 12.0 + uSeed)) * (1.0 - smoothstep(0.05, 0.62, r));

  vec3 soot = vec3(0.04, 0.032, 0.028);
  vec3 ember = vec3(2.4, 0.58, 0.06) * emberCracks * uGlow;

  float alpha = sootMask * 0.84 * uFade;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(soot + ember, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

interface LobeBlueprint {
  ox: number;
  oy: number;
  oz: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
  maxScale: number;
  delay: number;
  duration: number;
  heatBias: number;
}

const LOBE_BLUEPRINTS: readonly LobeBlueprint[] = [
  // Blazing rising stem & hero fireball core
  { ox: 0.0, oy: 0.55, oz: 0.0, vx: 0.15, vy: 5.8, vz: -0.1, baseScale: 0.55, maxScale: 2.75, delay: 0.0, duration: 1.75, heatBias: 0.42 },
  // Soaring mushroom crown billowing dark oil smoke over glowing embers
  { ox: 0.25, oy: 1.25, oz: -0.2, vx: -0.4, vy: 7.9, vz: 0.3, baseScale: 0.42, maxScale: 2.85, delay: 0.05, duration: 2.05, heatBias: 0.22 },
  { ox: -0.35, oy: 1.10, oz: 0.25, vx: 0.45, vy: 7.2, vz: -0.35, baseScale: 0.40, maxScale: 2.55, delay: 0.07, duration: 1.95, heatBias: 0.18 },
  // 5 explosive outward-rolling low/mid cauliflower billows (blazing fire cracks inside dark charcoal smoke!)
  { ox: 0.72, oy: 0.42, oz: 0.45, vx: 3.6, vy: 3.4, vz: 2.2, baseScale: 0.38, maxScale: 2.15, delay: 0.01, duration: 1.55, heatBias: 0.28 },
  { ox: -0.78, oy: 0.45, oz: 0.35, vx: -3.8, vy: 3.7, vz: 1.8, baseScale: 0.40, maxScale: 2.25, delay: 0.02, duration: 1.62, heatBias: 0.26 },
  { ox: 0.45, oy: 0.38, oz: -0.78, vx: 2.1, vy: 3.2, vz: -3.7, baseScale: 0.38, maxScale: 2.10, delay: 0.02, duration: 1.48, heatBias: 0.24 },
  { ox: -0.48, oy: 0.44, oz: -0.72, vx: -2.2, vy: 3.8, vz: -3.4, baseScale: 0.38, maxScale: 2.18, delay: 0.03, duration: 1.58, heatBias: 0.22 },
  { ox: 0.05, oy: 0.25, oz: 0.85, vx: 0.2, vy: 2.9, vz: 3.6, baseScale: 0.36, maxScale: 1.95, delay: 0.03, duration: 1.46, heatBias: 0.22 },
  // 3 thick churning charcoal-black oil smoke clouds wrapping the blast collar & rising stem
  { ox: 0.55, oy: 0.75, oz: -0.35, vx: 2.2, vy: 5.1, vz: -1.6, baseScale: 0.42, maxScale: 2.45, delay: 0.09, duration: 2.15, heatBias: -0.10 },
  { ox: -0.60, oy: 0.80, oz: 0.30, vx: -2.4, vy: 5.4, vz: 1.5, baseScale: 0.42, maxScale: 2.50, delay: 0.10, duration: 2.20, heatBias: -0.12 },
  { ox: 0.0, oy: 0.25, oz: 0.0, vx: 0.1, vy: 3.0, vz: 0.1, baseScale: 0.48, maxScale: 2.35, delay: 0.13, duration: 2.10, heatBias: -0.14 },
];

const ACTIVE_LOBE_BLUEPRINTS: readonly LobeBlueprint[] = IS_MOBILE_LITE
  ? [
      LOBE_BLUEPRINTS[0],
      LOBE_BLUEPRINTS[1],
      LOBE_BLUEPRINTS[3],
      LOBE_BLUEPRINTS[4],
      LOBE_BLUEPRINTS[5],
      LOBE_BLUEPRINTS[8],
    ]
  : LOBE_BLUEPRINTS;

const POOL_SIZE = 3;
const SPEAR_COUNT = IS_MOBILE_LITE ? 5 : 7;
const EMBER_COUNT = IS_MOBILE_LITE ? 16 : 30;
const SHRAPNEL_COUNT = IS_MOBILE_LITE ? 8 : 12;

interface PooledLobe {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  vel: THREE.Vector3;
  rotSpeed: THREE.Vector3;
  blueprint: LobeBlueprint;
}

interface PooledSpear {
  quat: THREE.Quaternion;
  dir: THREE.Vector3;
  maxLen: number;
  baseRad: number;
}

interface PooledEmber {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseLen: number;
}

interface PooledShrapnel {
  pos: THREE.Vector3;
  rot: THREE.Euler;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  baseScale: THREE.Vector3;
  life: number;
  maxLife: number;
  isRed: boolean;
}

interface ExplosionSlot {
  active: boolean;
  root: THREE.Group;
  age: number;
  maxDuration: number;
  flashCore: THREE.Mesh;
  flashCoreMat: THREE.MeshBasicMaterial;
  shockDome: THREE.Mesh;
  shockDomeMat: THREE.ShaderMaterial;
  groundRing: THREE.Mesh;
  groundRingMat: THREE.ShaderMaterial;
  scorchDecal: THREE.Mesh;
  scorchMat: THREE.ShaderMaterial;
  spearMat: THREE.ShaderMaterial;
  spearInst: THREE.InstancedMesh;
  spears: PooledSpear[];
  /** Always-visible persistent PointLight on desktop (null on mobile so NUM_POINT_LIGHTS stays 0!) */
  light: THREE.PointLight | null;
  lobes: PooledLobe[];
  emberInst: THREE.InstancedMesh;
  embers: PooledEmber[];
  shrapnelRedInst: THREE.InstancedMesh;
  shrapnelDarkInst: THREE.InstancedMesh;
  shrapnel: PooledShrapnel[];
}

/**
 * Zero-allocation, pre-warmed multi-stage fuel-barrel explosion pool.
 * Keeps a fixed pool of persistent PointLights (always visible in the scene graph at intensity=0 when idle)
 * and pre-allocated meshes/shaders so detonations NEVER trigger Three.js scene-wide shader recompilations
 * or per-blast GC stalls.
 */
export class BarrelExplosionFX {
  readonly group = new THREE.Group();

  private readonly pool: ExplosionSlot[] = [];
  private poolCursor = 0;

  private readonly lobeGeo = new THREE.IcosahedronGeometry(1.0, IS_MOBILE_LITE ? 2 : 3);
  private readonly flashGeo = new THREE.SphereGeometry(1.0, 14, 10);
  private readonly shockDomeGeo = new THREE.SphereGeometry(1.0, IS_MOBILE_LITE ? 20 : 32, IS_MOBILE_LITE ? 12 : 20);
  private readonly planeGeo = new THREE.PlaneGeometry(2.0, 2.0);
  private readonly spearGeo = new THREE.ConeGeometry(0.45, 1.0, 7, 1, true);
  private readonly emberGeo = new THREE.CylinderGeometry(0.024, 0.048, 1.0, 5);
  private readonly shrapnelGeo = new THREE.BoxGeometry(0.32, 0.05, 0.24);
  private readonly emberMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.9, 1.35, 0.28),
    transparent: true,
    opacity: 0.96,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private readonly shrapnelDarkMat = new THREE.MeshStandardMaterial({
    color: 0x241b18,
    roughness: 0.65,
    metalness: 0.72,
  });
  private readonly shrapnelRedMat = new THREE.MeshStandardMaterial({
    color: 0x8f2214,
    roughness: 0.55,
    metalness: 0.48,
  });
  private readonly tmpLook = new THREE.Vector3();
  private readonly tmpDummy = new THREE.Object3D();
  private readonly upY = new THREE.Vector3(0, 1, 0);

  constructor() {
    this.planeGeo.rotateX(-Math.PI * 0.5);
    this.emberGeo.rotateX(Math.PI * 0.5);
    this.spearGeo.translate(0, 0.5, 0);

    for (let i = 0; i < POOL_SIZE; i++) {
      this.pool.push(this.createSlot());
    }
  }

  private createSlot(): ExplosionSlot {
    const root = new THREE.Group();
    root.visible = false;
    this.group.add(root);

    // Persistent PointLight on desktop only; omitted on mobile so NUM_POINT_LIGHTS stays 0 across all scene shaders!
    let light: THREE.PointLight | null = null;
    if (!IS_MOBILE_LITE) {
      light = new THREE.PointLight(0xff7e1f, 0, 46, 1.45);
      light.position.set(0, -500, 0);
      this.group.add(light);
    }

    const flashCoreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.4, 2.1, 0.75),
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flashCore = new THREE.Mesh(this.flashGeo, flashCoreMat);
    flashCore.position.set(0, 0.55, 0);
    flashCore.renderOrder = 5;
    root.add(flashCore);

    const spearMat = new THREE.ShaderMaterial({
      vertexShader: FLAME_SPEAR_VERT,
      fragmentShader: FLAME_SPEAR_FRAG,
      uniforms: { uAge: { value: 0 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    spearMat.customProgramCacheKey = () => 'barrel-flame-spear-v1';

    const spearInst = new THREE.InstancedMesh(this.spearGeo, spearMat, SPEAR_COUNT);
    spearInst.renderOrder = 4;
    spearInst.frustumCulled = false;
    spearInst.count = 0;
    root.add(spearInst);

    const spears: PooledSpear[] = [];
    for (let i = 0; i < SPEAR_COUNT; i++) {
      spears.push({
        quat: new THREE.Quaternion(),
        dir: new THREE.Vector3(0, 1, 0),
        maxLen: 4.0,
        baseRad: 0.9,
      });
    }

    const shockDomeMat = new THREE.ShaderMaterial({
      vertexShader: SHOCK_DOME_VERT,
      fragmentShader: SHOCK_DOME_FRAG,
      uniforms: { uAge: { value: 0 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    shockDomeMat.customProgramCacheKey = () => 'barrel-shock-dome-v1';
    const shockDome = new THREE.Mesh(this.shockDomeGeo, shockDomeMat);
    shockDome.position.set(0, 0.30, 0);
    shockDome.renderOrder = 6;
    root.add(shockDome);

    const groundRingMat = new THREE.ShaderMaterial({
      vertexShader: GROUND_RING_VERT,
      fragmentShader: GROUND_RING_FRAG,
      uniforms: {
        uAge: { value: 0 },
        uSeed: { value: 0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    groundRingMat.customProgramCacheKey = () => 'barrel-ground-ring-v1';
    const groundRing = new THREE.Mesh(this.planeGeo, groundRingMat);
    groundRing.renderOrder = 3;
    root.add(groundRing);

    const scorchMat = new THREE.ShaderMaterial({
      vertexShader: SCORCH_VERT,
      fragmentShader: SCORCH_FRAG,
      uniforms: {
        uGlow: { value: 1.0 },
        uFade: { value: 1.0 },
        uSeed: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    scorchMat.customProgramCacheKey = () => 'barrel-scorch-v1';
    const scorchDecal = new THREE.Mesh(this.planeGeo, scorchMat);
    scorchDecal.scale.setScalar(3.8);
    root.add(scorchDecal);

    const lobes: PooledLobe[] = [];
    for (let i = 0; i < ACTIVE_LOBE_BLUEPRINTS.length; i++) {
      const bp = ACTIVE_LOBE_BLUEPRINTS[i];
      const mat = new THREE.ShaderMaterial({
        vertexShader: FIREBALL_VERT,
        fragmentShader: FIREBALL_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uAge: { value: 0 },
          uSeed: { value: i * 13.7 },
          uHeatBias: { value: bp.heatBias },
        },
        transparent: true,
        depthWrite: false,
      });
      mat.customProgramCacheKey = () => 'barrel-fireball-v1';
      const mesh = new THREE.Mesh(this.lobeGeo, mat);
      mesh.renderOrder = 2;
      root.add(mesh);
      lobes.push({
        mesh,
        mat,
        vel: new THREE.Vector3(),
        rotSpeed: new THREE.Vector3(),
        blueprint: bp,
      });
    }

    const emberInst = new THREE.InstancedMesh(this.emberGeo, this.emberMat, EMBER_COUNT);
    emberInst.frustumCulled = false;
    emberInst.count = 0;
    root.add(emberInst);
    const embers: PooledEmber[] = [];
    for (let i = 0; i < EMBER_COUNT; i++) {
      embers.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 1, baseLen: 0.6 });
    }

    const redCap = Math.ceil(SHRAPNEL_COUNT / 2);
    const darkCap = Math.floor(SHRAPNEL_COUNT / 2);
    const shrapnelRedInst = new THREE.InstancedMesh(this.shrapnelGeo, this.shrapnelRedMat, Math.max(1, redCap));
    const shrapnelDarkInst = new THREE.InstancedMesh(this.shrapnelGeo, this.shrapnelDarkMat, Math.max(1, darkCap));
    shrapnelRedInst.castShadow = false;
    shrapnelDarkInst.castShadow = false;
    shrapnelRedInst.frustumCulled = false;
    shrapnelDarkInst.frustumCulled = false;
    shrapnelRedInst.count = 0;
    shrapnelDarkInst.count = 0;
    root.add(shrapnelRedInst, shrapnelDarkInst);
    const shrapnel: PooledShrapnel[] = [];
    for (let i = 0; i < SHRAPNEL_COUNT; i++) {
      shrapnel.push({
        pos: new THREE.Vector3(),
        rot: new THREE.Euler(),
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        baseScale: new THREE.Vector3(1, 1, 1),
        life: 0,
        maxLife: 1,
        isRed: i % 2 === 0,
      });
    }

    return {
      active: false,
      root,
      age: 0,
      maxDuration: 8.5,
      flashCore,
      flashCoreMat,
      shockDome,
      shockDomeMat,
      groundRing,
      groundRingMat,
      scorchDecal,
      scorchMat,
      spearMat,
      spearInst,
      spears,
      light,
      lobes,
      emberInst,
      embers,
      shrapnelRedInst,
      shrapnelDarkInst,
      shrapnel,
    };
  }

  /**
   * Pre-compiles all 5 explosion GPU shaders & pooled shrapnel materials during world load
   * so the very first detonation in a run has zero shader-compilation hitch.
   */
  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene): void {
    const runPrewarm = () => {
      const slot = this.pool[0];
      if (!slot || slot.active || this.pool.length === 0) return;

      slot.root.visible = true;
      slot.root.scale.setScalar(0.0001);
      slot.flashCore.visible = true;
      slot.shockDome.visible = true;
      slot.groundRing.visible = true;
      slot.scorchDecal.visible = true;
      slot.spearInst.visible = true;
      slot.spearInst.count = 1;
      for (const l of slot.lobes) l.mesh.visible = true;
      slot.emberInst.visible = true;
      slot.emberInst.count = 1;
      slot.shrapnelRedInst.visible = true;
      slot.shrapnelRedInst.count = 1;
      slot.shrapnelDarkInst.visible = true;
      slot.shrapnelDarkInst.count = 1;

      if (typeof renderer.compileAsync === 'function') {
        void renderer.compileAsync(scene, camera).finally(() => {
          if (!slot.active) {
            slot.root.scale.setScalar(1);
            slot.root.visible = false;
          }
        });
      } else {
        renderer.compile(scene, camera);
        slot.root.scale.setScalar(1);
        slot.root.visible = false;
      }
    };

    if (IS_MOBILE_LITE) {
      // Defer async shader prewarm slightly after initial mobile paint so boot stays instant AND first barrel blast never hitches
      window.setTimeout(runPrewarm, 180);
    } else {
      runPrewarm();
    }
  }

  /**
   * Activates a pre-allocated explosion slot at `origin` with zero geometry/material/light allocation.
   */
  spawnExplosion(
    origin: THREE.Vector3,
    groundY: number,
    emitDustPuff?: (
      x: number,
      y: number,
      z: number,
      vx: number,
      vy: number,
      vz: number,
      startSize: number,
      endSize: number,
      maxLife: number,
      alpha: number
    ) => void
  ): void {
    if (this.pool.length === 0) return;

    // Prefer an idle slot; otherwise recycle the oldest active slot (never cuts off a fresh chain fireball & never out-of-bounds!)
    let slot = this.pool.find((s) => !s.active);
    if (!slot) {
      let oldest = this.pool[0];
      for (let i = 1; i < this.pool.length; i++) {
        if (this.pool[i].age > oldest.age) {
          oldest = this.pool[i];
        }
      }
      slot = oldest;
      this.poolCursor = (this.poolCursor + 1) % this.pool.length;
    }

    const seed = Math.random() * 100;
    const relGroundY = groundY - origin.y;

    slot.active = true;
    slot.age = 0;
    slot.root.position.copy(origin);
    slot.root.scale.setScalar(1);
    slot.root.visible = true;

    // 1. Reposition persistent fire PointLight & ignite intensity (desktop)
    if (slot.light) {
      slot.light.position.set(origin.x, origin.y + 1.5, origin.z);
      slot.light.intensity = 34;
    }

    // 2. Incandescent core flash
    slot.flashCore.visible = true;
    slot.flashCore.scale.setScalar(0.45);
    slot.flashCoreMat.opacity = 0.94;
    slot.flashCoreMat.color.setRGB(3.4, 2.1, 0.75);

    // 3. Radial flame-jet spears (single InstancedMesh draw call)
    slot.spearMat.uniforms.uAge.value = 0;
    slot.spearInst.visible = true;
    slot.spearInst.count = slot.spears.length;
    for (let i = 0; i < slot.spears.length; i++) {
      const sp = slot.spears[i];
      const az = (i / SPEAR_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.42;
      const elev = i === 0 ? 1.25 : 0.22 + Math.random() * 0.78;
      sp.dir.set(
        Math.cos(az) * Math.cos(elev),
        Math.sin(elev),
        Math.sin(az) * Math.cos(elev)
      ).normalize();
      sp.maxLen = 3.4 + Math.random() * 2.6;
      sp.baseRad = 0.75 + Math.random() * 0.55;
      sp.quat.setFromUnitVectors(this.upY, sp.dir);
      this.tmpDummy.position.set(0, 0.45, 0);
      this.tmpDummy.quaternion.copy(sp.quat);
      this.tmpDummy.scale.set(sp.baseRad, 0.5, sp.baseRad);
      this.tmpDummy.updateMatrix();
      slot.spearInst.setMatrixAt(i, this.tmpDummy.matrix);
    }
    slot.spearInst.instanceMatrix.needsUpdate = true;

    // 4. Transparent Mach shockwave dome
    slot.shockDome.visible = true;
    slot.shockDome.scale.setScalar(1.0);
    slot.shockDomeMat.uniforms.uAge.value = 0;

    // 5. Ground-hugging shockwave ring
    slot.groundRing.visible = true;
    slot.groundRing.position.set(0, relGroundY + 0.14, 0);
    slot.groundRing.scale.setScalar(1.0);
    slot.groundRingMat.uniforms.uAge.value = 0;
    slot.groundRingMat.uniforms.uSeed.value = seed;

    // 6. Scorched blast crater
    slot.scorchDecal.visible = true;
    slot.scorchDecal.position.set(0, relGroundY + 0.06, 0);
    slot.scorchMat.uniforms.uGlow.value = 1.0;
    slot.scorchMat.uniforms.uFade.value = 1.0;
    slot.scorchMat.uniforms.uSeed.value = seed + 17.3;

    // 7. Reset 11 volumetric cauliflower pyro lobes
    for (let i = 0; i < slot.lobes.length; i++) {
      const l = slot.lobes[i];
      const bp = l.blueprint;
      l.mesh.position.set(bp.ox, bp.oy, bp.oz);
      l.mesh.rotation.set(0, 0, 0);
      l.mesh.scale.setScalar(bp.baseScale);
      l.mesh.visible = bp.delay === 0;
      l.vel.set(bp.vx, bp.vy, bp.vz);
      l.rotSpeed.set(
        (Math.random() - 0.5) * 2.4,
        (Math.random() - 0.5) * 2.6,
        (Math.random() - 0.5) * 2.4
      );
      l.mat.uniforms.uTime.value = 0;
      l.mat.uniforms.uAge.value = 0;
      l.mat.uniforms.uSeed.value = seed + i * 13.7;
      l.mat.uniforms.uHeatBias.value = bp.heatBias;
    }

    // 8. Reset molten ballistic ember streaks (single InstancedMesh draw call)
    slot.emberInst.visible = true;
    slot.emberInst.count = slot.embers.length;
    for (let i = 0; i < slot.embers.length; i++) {
      const em = slot.embers[i];
      const az = Math.random() * Math.PI * 2;
      const elev = 0.16 + Math.random() * 0.96;
      const spd = 12 + Math.random() * 20;
      em.vel.set(
        Math.cos(az) * Math.cos(elev) * spd,
        Math.sin(elev) * spd + 3.2,
        Math.sin(az) * Math.cos(elev) * spd
      );
      em.pos.set(
        (Math.random() - 0.5) * 0.6,
        0.35 + Math.random() * 0.55,
        (Math.random() - 0.5) * 0.6
      );
      em.baseLen = 0.42 + Math.random() * 0.92;
      em.maxLife = 0.45 + Math.random() * 0.72;
      em.life = em.maxLife;
      this.tmpDummy.position.copy(em.pos);
      this.tmpDummy.scale.set(1, 1, em.baseLen);
      this.tmpLook.copy(em.pos).add(em.vel);
      this.tmpDummy.lookAt(this.tmpLook);
      this.tmpDummy.updateMatrix();
      slot.emberInst.setMatrixAt(i, this.tmpDummy.matrix);
    }
    slot.emberInst.instanceMatrix.needsUpdate = true;

    // 9. Reset tumbling charred steel drum shrapnel fragments (2 InstancedMesh draw calls)
    let redCount = 0;
    let darkCount = 0;
    for (let i = 0; i < slot.shrapnel.length; i++) {
      const sh = slot.shrapnel[i];
      const az = (i / SHRAPNEL_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = 6.5 + Math.random() * 11.0;
      sh.vel.set(
        Math.cos(az) * spd,
        6.5 + Math.random() * 8.5,
        Math.sin(az) * spd
      );
      sh.rotVel.set(
        (Math.random() - 0.5) * 19,
        (Math.random() - 0.5) * 19,
        (Math.random() - 0.5) * 19
      );
      sh.baseScale.set(
        0.7 + Math.random() * 0.85,
        0.8 + Math.random() * 0.7,
        0.65 + Math.random() * 0.85
      );
      sh.pos.set(Math.cos(az) * 0.35, 0.45 + Math.random() * 0.4, Math.sin(az) * 0.35);
      sh.rot.set(0, 0, 0);
      sh.maxLife = 1.05 + Math.random() * 0.60;
      sh.life = sh.maxLife;
      this.tmpDummy.position.copy(sh.pos);
      this.tmpDummy.rotation.copy(sh.rot);
      this.tmpDummy.scale.copy(sh.baseScale);
      this.tmpDummy.updateMatrix();
      if (sh.isRed) slot.shrapnelRedInst.setMatrixAt(redCount++, this.tmpDummy.matrix);
      else slot.shrapnelDarkInst.setMatrixAt(darkCount++, this.tmpDummy.matrix);
    }
    slot.shrapnelRedInst.count = redCount;
    slot.shrapnelRedInst.visible = redCount > 0;
    slot.shrapnelRedInst.instanceMatrix.needsUpdate = true;
    slot.shrapnelDarkInst.count = darkCount;
    slot.shrapnelDarkInst.visible = darkCount > 0;
    slot.shrapnelDarkInst.instanceMatrix.needsUpdate = true;

    // 10. Radial ground-hugging canyon dust wave kicked up by the shockwave
    if (emitDustPuff) {
      const ringCount = 18;
      for (let i = 0; i < ringCount; i++) {
        const ang = (i / ringCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
        const spd = 9.0 + Math.random() * 5.8;
        emitDustPuff(
          origin.x + Math.cos(ang) * 1.1,
          groundY + 0.35 + Math.random() * 0.3,
          origin.z + Math.sin(ang) * 1.1,
          Math.cos(ang) * spd,
          0.9 + Math.random() * 1.4,
          Math.sin(ang) * spd,
          1.3 + Math.random() * 0.5,
          5.0 + Math.random() * 1.8,
          1.20 + Math.random() * 0.45,
          0.54
        );
      }
    }
  }

  update(dt: number): void {
    const dragLobe = Math.exp(-1.95 * dt);
    const dragLobeY = Math.exp(-1.25 * dt);
    const dragEmber = Math.exp(-0.95 * dt);

    for (let i = 0; i < this.pool.length; i++) {
      const ex = this.pool[i];
      if (!ex.active) continue;

      ex.age += dt;
      if (ex.age >= ex.maxDuration) {
        ex.active = false;
        ex.root.visible = false;
        if (ex.light) ex.light.intensity = 0;
        continue;
      }

      // 1. Dynamic flickering firelight (persistent PointLight — intensity only!)
      if (ex.light) {
        if (ex.age < 1.4) {
          const lt = ex.age / 1.4;
          const flicker = 0.82 + 0.18 * Math.sin(ex.age * 54.0) * Math.cos(ex.age * 33.0);
          ex.light.intensity = 34.0 * Math.pow(1.0 - lt, 1.85) * flicker;
        } else {
          ex.light.intensity = 0;
        }
      }

      // 2. Crisp short incandescent core flash
      if (ex.age < 0.21) {
        const u = ex.age / 0.21;
        const expand = Math.pow(Math.min(1, ex.age / 0.06), 0.45);
        ex.flashCore.visible = true;
        ex.flashCore.scale.setScalar(0.5 + expand * 1.75 * (1.0 - u * 0.35));
        ex.flashCoreMat.opacity = Math.pow(1.0 - u, 1.45);
        ex.flashCoreMat.color.setRGB(
          3.4 * (1.0 - u * 0.30),
          2.1 * (1.0 - u * 0.65),
          0.75 * (1.0 - u * 0.92)
        );
      } else {
        ex.flashCore.visible = false;
      }

      // 3. Jagged radial flame-jet spears (instanced)
      if (ex.age < 0.32) {
        const u = ex.age / 0.32;
        ex.spearMat.uniforms.uAge.value = u;
        const shoot = Math.pow(u, 0.40);
        ex.spearInst.visible = true;
        ex.spearInst.count = ex.spears.length;
        for (let s = 0; s < ex.spears.length; s++) {
          const sp = ex.spears[s];
          const curLen = 0.5 + shoot * sp.maxLen;
          const curRad = sp.baseRad * (1.0 - u * 0.45);
          this.tmpDummy.position.set(0, 0.45, 0);
          this.tmpDummy.quaternion.copy(sp.quat);
          this.tmpDummy.scale.set(curRad, curLen, curRad);
          this.tmpDummy.updateMatrix();
          ex.spearInst.setMatrixAt(s, this.tmpDummy.matrix);
        }
        ex.spearInst.instanceMatrix.needsUpdate = true;
      } else {
        ex.spearInst.visible = false;
        ex.spearInst.count = 0;
      }

      // 4. Razor-crisp transparent 3D Mach shockwave dome
      if (ex.age < 0.46) {
        const u = ex.age / 0.46;
        const radius = 1.0 + Math.pow(u, 0.54) * 16.5;
        ex.shockDome.visible = true;
        ex.shockDome.scale.set(radius, radius * 0.86, radius);
        ex.shockDomeMat.uniforms.uAge.value = u;
      } else {
        ex.shockDome.visible = false;
      }

      // 5. Ground-hugging fiery + dust blast shock ring
      if (ex.age < 0.54) {
        const u = ex.age / 0.54;
        const r = 1.1 + Math.pow(u, 0.56) * 15.2;
        ex.groundRing.visible = true;
        ex.groundRing.scale.setScalar(r);
        ex.groundRingMat.uniforms.uAge.value = u;
      } else {
        ex.groundRing.visible = false;
      }

      // 6. Scorched blast crater glowing embers cooling to ash
      ex.scorchMat.uniforms.uGlow.value = Math.max(0, 1.0 - ex.age / 3.4);
      ex.scorchMat.uniforms.uFade.value = ex.age > 5.5 ? Math.max(0, 1.0 - (ex.age - 5.5) / 3.0) : 1.0;

      // 7. 11 Cauliflower pyro fireball & black-oil-smoke billows
      for (let li = 0; li < ex.lobes.length; li++) {
        const l = ex.lobes[li];
        const bp = l.blueprint;
        const localAge = ex.age - bp.delay;
        if (localAge < 0) continue;
        if (localAge >= bp.duration) {
          l.mesh.visible = false;
          continue;
        }
        l.mesh.visible = true;
        const u = localAge / bp.duration;
        l.vel.x *= dragLobe;
        l.vel.z *= dragLobe;
        l.vel.y = l.vel.y * dragLobeY + 0.92 * dt;
        l.mesh.position.addScaledVector(l.vel, dt);
        l.mesh.rotation.x += l.rotSpeed.x * dt;
        l.mesh.rotation.y += l.rotSpeed.y * dt;
        l.mesh.rotation.z += l.rotSpeed.z * dt;

        const sc = bp.baseScale + (bp.maxScale - bp.baseScale) * Math.pow(u, 0.42);
        l.mesh.scale.set(sc * 1.06, sc * (0.94 + u * 0.28), sc * 1.06);
        l.mat.uniforms.uTime.value = localAge;
        l.mat.uniforms.uAge.value = u;
      }

      // 8. Blazing ballistic ember streaks aligned to flight velocity (single InstancedMesh)
      let activeEmbers = 0;
      for (let e = 0; e < ex.embers.length; e++) {
        const em = ex.embers[e];
        if (em.life <= 0) continue;
        em.life -= dt;
        if (em.life <= 0) continue;
        em.vel.y -= 18.0 * dt;
        em.vel.multiplyScalar(dragEmber);
        em.pos.addScaledVector(em.vel, dt);
        const frac = em.life / em.maxLife;
        const spd = em.vel.length();
        this.tmpDummy.position.copy(em.pos);
        this.tmpDummy.scale.set(
          0.6 + frac * 0.6,
          0.6 + frac * 0.6,
          Math.max(0.18, em.baseLen * Math.min(1.4, spd * 0.08) * frac)
        );
        this.tmpLook.copy(em.pos).add(em.vel);
        this.tmpDummy.lookAt(this.tmpLook);
        this.tmpDummy.updateMatrix();
        ex.emberInst.setMatrixAt(activeEmbers++, this.tmpDummy.matrix);
      }
      ex.emberInst.count = activeEmbers;
      ex.emberInst.visible = activeEmbers > 0;
      if (activeEmbers > 0) ex.emberInst.instanceMatrix.needsUpdate = true;

      // 9. Tumbling charred steel shrapnel scraps (2 InstancedMeshes)
      let activeRed = 0;
      let activeDark = 0;
      for (let s = 0; s < ex.shrapnel.length; s++) {
        const sh = ex.shrapnel[s];
        if (sh.life <= 0) continue;
        sh.life -= dt;
        if (sh.life <= 0) continue;
        sh.vel.y -= 22.0 * dt;
        sh.pos.addScaledVector(sh.vel, dt);
        sh.rot.x += sh.rotVel.x * dt;
        sh.rot.y += sh.rotVel.y * dt;
        sh.rot.z += sh.rotVel.z * dt;
        this.tmpDummy.position.copy(sh.pos);
        this.tmpDummy.rotation.copy(sh.rot);
        if (sh.life < 0.35) {
          const k = Math.max(0.01, sh.life / 0.35);
          this.tmpDummy.scale.copy(sh.baseScale).multiplyScalar(k);
        } else {
          this.tmpDummy.scale.copy(sh.baseScale);
        }
        this.tmpDummy.updateMatrix();
        if (sh.isRed) ex.shrapnelRedInst.setMatrixAt(activeRed++, this.tmpDummy.matrix);
        else ex.shrapnelDarkInst.setMatrixAt(activeDark++, this.tmpDummy.matrix);
      }
      ex.shrapnelRedInst.count = activeRed;
      ex.shrapnelRedInst.visible = activeRed > 0;
      if (activeRed > 0) ex.shrapnelRedInst.instanceMatrix.needsUpdate = true;
      ex.shrapnelDarkInst.count = activeDark;
      ex.shrapnelDarkInst.visible = activeDark > 0;
      if (activeDark > 0) ex.shrapnelDarkInst.instanceMatrix.needsUpdate = true;
    }
  }

  clear(): void {
    this.poolCursor = 0;
    for (const ex of this.pool) {
      ex.active = false;
      ex.root.visible = false;
      if (ex.light) ex.light.intensity = 0;
    }
  }

  dispose(): void {
    for (const ex of this.pool) {
      this.group.remove(ex.root);
      if (ex.light) this.group.remove(ex.light);
      ex.flashCoreMat.dispose();
      ex.spearMat.dispose();
      ex.spearInst.dispose();
      ex.emberInst.dispose();
      ex.shrapnelRedInst.dispose();
      ex.shrapnelDarkInst.dispose();
      ex.shockDomeMat.dispose();
      ex.groundRingMat.dispose();
      ex.scorchMat.dispose();
      for (const l of ex.lobes) l.mat.dispose();
    }
    this.pool.length = 0;
    this.lobeGeo.dispose();
    this.flashGeo.dispose();
    this.shockDomeGeo.dispose();
    this.planeGeo.dispose();
    this.spearGeo.dispose();
    this.emberGeo.dispose();
    this.shrapnelGeo.dispose();
    this.emberMat.dispose();
    this.shrapnelDarkMat.dispose();
    this.shrapnelRedMat.dispose();
  }
}
