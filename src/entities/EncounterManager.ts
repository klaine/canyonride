import type { SurfaceId } from '../world/RunLayout';
import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import { CanyonPath, PathBranch } from '../world/CanyonPath';
import type { WorldObstacleIndex } from '../world/WorldObstacles';
import { applyCanyonAerialHaze, CANYON_MACRO_PROBE_PARS, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { RoostFX } from './RoostFX';
import {
  applyEntityCavityAO,
  bakeCavityOcclusionAttribute,
  createBrushedSteelPBR,
  createEntitySurfaceMaterial,
  createExplosiveBarrelPBR,
  createFabricWeavePBR,
  createLeatherPBR,
  createWalnutGripPBR,
  GeometryPartSpec,
  mergeTransformedGeometries,
} from './EntityMaterials';
import { ShootableTarget, ShotHitResult } from './PistolCombat';
import { TrickSystem } from './TrickSystem';
import { BANDIT_VARIANTS, mixedHash, pickBanditVariant, type BanditVariant, type BanditVariantConfig } from './BanditVariants';
import { BarrelExplosionFX } from './BarrelExplosionFX';

/** Clay-pigeon flight time (s) and extra apex height (m). */
const SKEET_FLIGHT = 2.6;
const SKEET_APEX = 3.5;

interface BullseyeEntity {
  id: number;
  s: number;
  group: THREE.Group;
  plate: THREE.Mesh;
  shadowCasters: THREE.Object3D[];
  inShadow: boolean;
  target: ShootableTarget;
  alive: boolean;
  isAerial: boolean;
  swayPhase: number;
  /** Clay pigeon: 0 hanging, 1 in flight, 2 landed. Null for ordinary targets. */
  skeet: { phase: 0 | 1 | 2; t: number; from: THREE.Vector3; to: THREE.Vector3 } | null;
}

interface BarrelEntity {
  id: number;
  s: number;
  groundY: number;
  mesh: THREE.Object3D;
  bodyMesh: THREE.Mesh;
  inShadow: boolean;
  target: ShootableTarget;
  alive: boolean;
}

interface PendingChainBlast {
  barrel: BarrelEntity;
  timer: number;
  ownerTricks?: TrickSystem;
  ownerPlayerIdx?: number;
}

interface BanditEntity {
  id: number;
  s: number;
  branch: PathBranch;
  group: THREE.Group;
  armsPivot: THREE.Group;
  muzzleAnchor: THREE.Object3D;
  muzzleFlash: THREE.Mesh;
  headTarget: ShootableTarget;
  bodyTarget: ShootableTarget;
  variant: BanditVariant;
  hp: number;
  alive: boolean;
  dying: boolean;
  deathVel: THREE.Vector3;
  aimTimer: number;
  cooldown: number;
  recoil: number;
  muzzleFlashTimer: number;
  idlePhase: number;
  aimLine: THREE.Line;
  gunMuzzle: THREE.Vector3;
  spawnPos: THREE.Vector3;
  spawnRotY: number;
  hitFlashTimer: number;
  shadowCasters: THREE.Object3D[];
  inShadow: boolean;
}

interface EnemyBullet {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  mesh: THREE.Mesh;
  life: number;
  s: number;
  whizzed: boolean;
  damage: number;
}

/** A lobber's stick of dynamite: arcs onto the rider's line, sits, then goes off unless shot first. */
interface LobbedStick {
  mesh: THREE.Group;
  spark: THREE.Object3D;
  target: ShootableTarget;
  from: THREE.Vector3;
  to: THREE.Vector3;
  age: number;
  flight: number;
  fuse: number;
  arc: number;
  damage: number;
}

/** How far a lobbed stick's blast reaches (m). */
const LOB_BLAST_RADIUS = 3.6;

interface ParticleBurst {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  scaleRate: number;
}

interface SoftDustPuff {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxLife: number;
  startSize: number;
  endSize: number;
  seed: number;
  alpha: number;
  wet: boolean;
}

const MAX_DUST_PUFFS = 420;

/**
 * Generates a distressed frontier painted-wood bullseye target texture (wood grain + weathered red/cream rings + scratches)
 * so shootable targets integrate naturally into the sunlit canyon instead of looking like flat UI stickers.
 */
function createWeatheredBullseyeTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.49;

  // Base weathered timber board background
  ctx.fillStyle = '#6c513a';
  ctx.fillRect(0, 0, size, size);

  // Concentric painted frontier target rings (faded crimson & sun-bleached cream)
  const rings: [number, string][] = [
    [maxR, '#b83223'],
    [maxR * 0.66, '#e3d5ba'],
    [maxR * 0.34, '#b83223'],
    [maxR * 0.13, '#efe5ce'],
  ];
  for (const [rad, col] of rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
  }

  // Plank board seams & lengthwise wood grain scratches overlaid semi-transparently
  ctx.strokeStyle = 'rgba(34, 22, 14, 0.42)';
  ctx.lineWidth = 2;
  for (let y = 32; y < size; y += 54) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let i = 0; i < 140; i++) {
    const y = (i * 19.7) % size;
    const x0 = ((i * 53.3) % size) - 30;
    const len = 35 + ((i * 29.1) % 70);
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(235, 218, 185, 0.14)' : 'rgba(42, 26, 15, 0.16)';
    ctx.lineWidth = 1 + (i % 2);
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x0 + len, y + ((i % 3) - 1) * 1.2);
    ctx.stroke();
  }

  // Subtle dusty edge vignette & rusted rim wear
  const grad = ctx.createRadialGradient(cx, cy, maxR * 0.65, cx, cy, maxR);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(45, 25, 14, 0.34)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const SOFT_DUST_VERT = /* glsl */ `
uniform float uPixelsPerUnit;
attribute float aSize;
attribute float aAlpha;
attribute float aSeed;
varying float vAlpha;
varying float vSeed;
varying vec3 vWorldPos;

void main() {
  vAlpha = aAlpha;
  vSeed = aSeed;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_PointSize = clamp(aSize * uPixelsPerUnit / max(0.8, -mvPosition.z), 1.0, 420.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SOFT_DUST_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uWetness;
uniform vec3 uDustColor;
varying float vAlpha;
varying float vSeed;
varying vec3 vWorldPos;
${CANYON_MACRO_PROBE_PARS}

float dHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float dNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(dHash(i), dHash(i + vec2(1.0, 0.0)), f.x),
    mix(dHash(i + vec2(0.0, 1.0)), dHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  if (vAlpha <= 0.004) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r = length(uv);
  if (r > 1.0) discard;

  const float dummySeed = 0.0;
  float puffWet = vSeed < 0.0 ? 1.0 : 0.0;
  float absSeed = abs(vSeed);
  float wetMix = max(smoothstep(0.15, 0.55, uWetness), puffWet);
  // Billowing organic cloud edge in dry weather; sharper beaded rooster-tail water spray droplets in Monsoon Rain or Fords!
  vec2 np = uv * mix(2.1, 3.0, wetMix) + vec2(absSeed * 13.7, absSeed * 7.3);
  float wisp = dNoise(np) * 0.65 + dNoise(np * 2.4) * 0.35;
  float radial = pow(max(0.0, 1.0 - r * r), mix(1.65, 1.25, wetMix));
  float threshLo = mix(0.18, 0.14, wetMix);
  float threshHi = mix(0.72, 0.86, wetMix);
  float density = radial * smoothstep(threshLo, threshHi, wisp + (1.0 - r) * mix(0.45, 0.28, wetMix));
  float alpha = density * vAlpha * mix(1.0, 1.35, wetMix);
  if (alpha <= 0.004) discard;

  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float sunScatter = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 3.0);
  float puffShade = 0.72 + 0.28 * (-uv.y * 0.5 + 0.5) + (wisp - 0.5) * 0.16;

  // Airborne soil: dim in canyon shade, warm in sun, and glowing when the sun shines through it toward the camera
  vec2 lit = sampleCanyonMacroLight(vWorldPos);
  vec3 dryDust = uDustColor * (0.46 * lit.y + lit.x * (0.85 * puffShade + 1.9 * sunScatter));
  // Glistening silver-blue translucent water droplets + bright specular rim glints
  float dropletGlint = smoothstep(0.68, 0.94, wisp) * 0.42;
  vec3 wetSpray = vec3(0.66, 0.75, 0.84) * (0.68 + 0.32 * puffShade) + vec3(0.55, 0.58, 0.62) * (sunScatter + dropletGlint);
  wetSpray *= 0.16 * lit.y + 0.55 * lit.x;
  vec3 outCol = mix(dryDust, wetSpray, wetMix);

  gl_FragColor = vec4(outCol, clamp(alpha, 0.0, 0.92));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const MAX_TRACK_NODES = 220;

const TIRE_TRACK_VERT = /* glsl */ `
attribute vec3 aTrackMeta; // (cumulativeDistMeters, stampTimeSeconds, skidIntensity)
varying vec2 vTrackUv;
varying vec3 vTrackMeta;
varying vec3 vWorldPos;

void main() {
  vTrackUv = uv;
  vTrackMeta = aTrackMeta;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const TIRE_TRACK_FRAG = /* glsl */ `
uniform float uTime;
uniform float uWetness;
uniform vec3 uSunDir;
varying vec2 vTrackUv;
varying vec3 vTrackMeta;
varying vec3 vWorldPos;

void main() {
  float age = uTime - vTrackMeta.y;
  if (vTrackMeta.y <= 0.0001 || age < 0.0 || age > 11.5) discard;

  float ageFade = 1.0 - smoothstep(4.5, 11.5, age);
  float lat = abs(vTrackUv.x * 2.0 - 1.0); // 0 = center of tire rut, 1 = outer edge
  float edgeFeather = 1.0 - smoothstep(0.52, 1.0, lat);

  // Staggered MX knobby tire lug tread impression along distance (vTrackMeta.x in meters)
  float lugCycle = vTrackMeta.x * 16.5;
  float centerLug = smoothstep(0.15, 0.55, sin(lugCycle)) * (1.0 - smoothstep(0.0, 0.48, lat));
  float sidePhase = vTrackUv.x < 0.5 ? 0.0 : 3.14159;
  float shoulderLug = smoothstep(0.25, 0.68, sin(lugCycle + sidePhase)) * smoothstep(0.32, 0.68, lat) * (1.0 - smoothstep(0.75, 0.98, lat));
  float rutBase = 0.52 + 0.48 * max(centerLug, shoulderLug);

  float intensity = clamp(vTrackMeta.z, 0.35, 1.35);
  float wetMix = smoothstep(0.15, 0.58, uWetness);
  float alpha = edgeFeather * rutBase * ageFade * intensity * mix(0.42, 0.62, wetMix);
  if (alpha <= 0.005) discard;

  // Churned dark earth/sandstone rut in dry conditions; wet specular puddle-filled mud rut in Monsoon Rain!
  vec3 dryRut = vec3(0.14, 0.085, 0.052);
  vec3 wetMud = vec3(0.065, 0.048, 0.038);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 H = normalize(V + normalize(uSunDir));
  float waterSheen = pow(max(H.y, 0.0), 36.0) * 0.55 + pow(1.0 - max(V.y, 0.0), 4.0) * 0.18;
  vec3 col = mix(dryRut, wetMud + vec3(0.45, 0.50, 0.56) * waterSheen * (1.0 - lat * 0.6), wetMix);

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** What the tyres are doing, for dust, clods & skid marks. */
export interface RidingState {
  braking: boolean;
  throttle: boolean;
  /** 0..1 */
  sliding: number;
  /** 0..1 rear-wheel spin excess above ground speed */
  wheelSpin?: number;
  surface: SurfaceId;
  /** Auto Steering holds a predictable line, so bandit shots are aimed to pass beside it. */
  assist?: boolean;
}

const RIDING_IDLE: RidingState = { braking: false, throttle: false, sliding: 0, wheelSpin: 0, surface: 'dirt' };
const SURFACE_DUST: Record<SurfaceId, number> = { dirt: 1, sand: 1.6, slickrock: 0.3, water: 1.5 };

export interface ExtraRiderInfo {
  s: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  grounded: boolean;
  onWoodBridge: boolean;
  riding: RidingState;
  active: boolean;
  assist?: boolean;
}

export interface EncounterUpdateResult {
  playerHitDamage: number;
  extraHitDamages?: number[];
  explosionShake: number;
  targetHitCombo: boolean;
  barrelExploded: boolean;
  explosionPos?: THREE.Vector3;
  chainExplosions?: Array<{ pos: THREE.Vector3; ownerPlayerIdx?: number }>;
  enemyFired?: boolean;
  bulletWhiz?: boolean;
}

export class EncounterManager {
  readonly group = new THREE.Group();
  readonly activeTargets: ShootableTarget[] = [];
  private readonly externalTargets = new Map<
    ShootableTarget,
    (headshot: boolean, airborne: boolean, blast?: boolean) => void
  >();

  private readonly bullseyes: BullseyeEntity[] = [];
  private readonly barrels: BarrelEntity[] = [];
  /** Optional callback fired when a barrel detonation breaches a Powder Quarry barricade. */
  onBarricadeBreach?: (breachId: number, tricks: TrickSystem, ownerPlayerIdx?: number) => void;
  private readonly pendingChainBlasts: PendingChainBlast[] = [];
  private readonly explosionFX = new BarrelExplosionFX();
  private readonly bandits: BanditEntity[] = [];
  private readonly enemyBullets: EnemyBullet[] = [];
  /** Spent rounds, meshes hidden but still in `group`, for `fireAtRider` to reuse. */
  private readonly bulletPool: EnemyBullet[] = [];
  private readonly sticks: LobbedStick[] = [];
  private readonly stickPool: LobbedStick[] = [];
  private nextStickId = -2000;
  private readonly particles: ParticleBurst[] = [];

  // Soft billowing desert dust particle system (THREE.Points, no depth write)
  private readonly roost: RoostFX;
  private readonly tmpRearTyre = new THREE.Vector3();
  private readonly dustPuffs: SoftDustPuff[] = [];
  private dustCursor = 0;
  private tireDustAccum = 0;
  private readonly extraDustAccum: number[] = [0, 0, 0];
  private readonly tmpExtraChests: THREE.Vector3[] = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private readonly dustGeo: THREE.BufferGeometry;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly dustPosArr = new Float32Array(MAX_DUST_PUFFS * 3);
  private readonly dustSizeArr = new Float32Array(MAX_DUST_PUFFS);
  private readonly dustAlphaArr = new Float32Array(MAX_DUST_PUFFS);
  private readonly dustSeedArr = new Float32Array(MAX_DUST_PUFFS);
  private activeDustCount = 0;

  // Zero-allocation ring-buffered Persistent Knobby Tire Track Ribbon Decal
  private readonly tireTrackGeo: THREE.BufferGeometry;
  private readonly tireTrackMat: THREE.ShaderMaterial;
  private readonly trackPosArr = new Float32Array(MAX_TRACK_NODES * 2 * 3);
  private readonly trackMetaArr = new Float32Array(MAX_TRACK_NODES * 2 * 3);
  private readonly trackIdxArr = new Uint16Array(MAX_TRACK_NODES * 6);
  private trackCursor = -1;
  private trackCumDist = 0;
  private trackWasGrounded = false;
  private readonly lastTrackPos = new THREE.Vector3(0, -9999, 0);
  private landingSkidBoost = 0;

  // Pooled debris chip meshes + scratch vectors for zero-allocation combat & update loops
  /** Finished debris bits, meshes hidden but still in `group`, for `acquireBurst` to reuse. */
  private readonly burstPool: ParticleBurst[] = [];
  private readonly tmpRiderChest = new THREE.Vector3();
  private readonly tmpToPlayer = new THREE.Vector3();
  private readonly tmpAimSpot = new THREE.Vector3();
  private readonly shotResult: EncounterUpdateResult = {
    playerHitDamage: 0,
    explosionShake: 0,
    targetHitCombo: false,
    barrelExploded: false,
    explosionPos: undefined,
  };
  private readonly updateResult: EncounterUpdateResult = {
    playerHitDamage: 0,
    explosionShake: 0,
    targetHitCombo: false,
    barrelExploded: false,
  };
  private readonly updateExtraDamages: number[] = [0, 0, 0];
  private readonly tmpPrevPos = new THREE.Vector3();
  private readonly tmpStepDir = new THREE.Vector3();
  private readonly tmpToRider = new THREE.Vector3();
  private readonly tmpClosestPt = new THREE.Vector3();
  private readonly tmpBulletLook = new THREE.Vector3();

  banditsEliminated = 0;
  targetsHit = 0;
  totalTargetsAndBandits = 0;

  private nextId = 1;
  private readonly path: CanyonPath;
  private readonly rng: SeededRandom;
  /** Separate stream so runtime shots never disturb the layout stream. */
  private readonly shotRng: SeededRandom;
  private readonly tricks: TrickSystem;
  private readonly enemiesEnabled: boolean;

  // Shared Geometries, Materials & Textures (pooled for crisp performance & clean disposal)
  private readonly extraGeos: THREE.BufferGeometry[] = [];
  private readonly extraMats: THREE.Material[] = [];
  private readonly extraTexs: THREE.Texture[] = [];
  private readonly burstMatCache = new Map<number, THREE.Material>();

  private readonly bullseyeGeo = new THREE.CylinderGeometry(0.85, 0.85, 0.14, 20);
  private readonly bullseyeRimGeo = new THREE.TorusGeometry(0.86, 0.055, 8, 24);
  private readonly postGeo = new THREE.CylinderGeometry(0.08, 0.1, 2.8, 7);
  private readonly barrelGeo = new THREE.CylinderGeometry(0.49, 0.51, 1.36, 18);
  private readonly barrelTrimGeo: THREE.BufferGeometry;
  private readonly barrelCapsGeo: THREE.BufferGeometry;
  private readonly bulletGeo = new THREE.CapsuleGeometry(0.09, 0.65, 4, 8);
  private readonly particleGeo = new THREE.DodecahedronGeometry(0.24, 0);

  private readonly bullseyeTex: THREE.CanvasTexture;
  private readonly bullseyeMat: THREE.MeshStandardMaterial;
  private readonly bullseyeSideMat: THREE.MeshStandardMaterial;
  private readonly bullseyeIronMat: THREE.MeshStandardMaterial;
  private readonly barrelMat: THREE.MeshStandardMaterial;
  private readonly barrelLidMat: THREE.MeshStandardMaterial;
  private readonly postMat: THREE.MeshStandardMaterial;
  private readonly ropeMat: THREE.MeshStandardMaterial;
  private readonly bulletMat = new THREE.MeshBasicMaterial({ color: 0xff9238 });
  private readonly stickGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.5, 8);
  private readonly stickMat = new THREE.MeshStandardMaterial({ color: 0xb3261a, roughness: 0.7 });
  private readonly sparkGeo = new THREE.SphereGeometry(0.09, 8, 6);
  private readonly sparkMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 3.4, 1) });
  private readonly aimLineAmberMat = new THREE.LineBasicMaterial({
    color: 0xffb84d,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  private readonly aimLineRedMat = new THREE.LineBasicMaterial({
    color: 0xff3b1f,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });

  constructor(
    path: CanyonPath,
    uniforms: CanyonShaderUniforms,
    tricks: TrickSystem,
    enemiesEnabled = true
  ) {
    this.path = path;
    this.rng = new SeededRandom(`${path.seed}-encounters-v1`);
    this.shotRng = new SeededRandom(`${path.seed}-bandit-shots`);
    this.tricks = tricks;
    this.enemiesEnabled = enemiesEnabled;

    this.bullseyeGeo.rotateX(Math.PI * 0.5);
    this.bulletGeo.rotateX(Math.PI * 0.5);

    // Pre-merge static barrel steel reinforcement hoops + lid and twin bung caps (8 -> 3 meshes per barrel!)
    {
      const ribUnit = new THREE.TorusGeometry(0.505, 0.026, 7, 20);
      ribUnit.rotateX(Math.PI * 0.5);
      const lidUnit = new THREE.CylinderGeometry(0.45, 0.45, 0.04, 16);
      const capUnit = new THREE.CylinderGeometry(0.055, 0.055, 0.05, 8);
      const d = new THREE.Object3D();
      const trimParts: GeometryPartSpec[] = [];
      for (const ry of [-0.64, -0.22, 0.22, 0.65]) {
        d.position.set(0, ry, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        trimParts.push({ geo: ribUnit, matrix: d.matrix.clone() });
      }
      d.position.set(0, 0.67, 0);
      d.updateMatrix();
      trimParts.push({ geo: lidUnit, matrix: d.matrix.clone() });
      this.barrelTrimGeo = mergeTransformedGeometries(trimParts);

      const capParts: GeometryPartSpec[] = [];
      d.position.set(0.20, 0.70, 0.08);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      capParts.push({ geo: capUnit, matrix: d.matrix.clone() });
      d.position.set(-0.22, 0.70, -0.06);
      d.scale.set(0.65, 0.9, 0.65);
      d.updateMatrix();
      capParts.push({ geo: capUnit, matrix: d.matrix.clone() });
      this.barrelCapsGeo = mergeTransformedGeometries(capParts);

      ribUnit.dispose();
      lidUnit.dispose();
      capUnit.dispose();
    }

    this.bullseyeTex = createWeatheredBullseyeTexture();

    this.bullseyeMat = new THREE.MeshStandardMaterial({
      map: this.bullseyeTex,
      normalMap: uniforms.planks.normalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      color: 0xffffff,
      emissive: 0x1a0603,
      roughness: 0.78,
      metalness: 0.04,
    });
    applyCanyonAerialHaze(this.bullseyeMat, uniforms, 'target-bullseye-v2');

    this.bullseyeSideMat = new THREE.MeshStandardMaterial({
      map: uniforms.planks.map,
      color: 0x8b6a4e,
      roughness: 0.90,
      metalness: 0.02,
    });
    applyCanyonAerialHaze(this.bullseyeSideMat, uniforms, 'target-side');

    this.bullseyeIronMat = new THREE.MeshStandardMaterial({
      color: 0x352c27,
      roughness: 0.58,
      metalness: 0.72,
      envMapIntensity: 0.48,
    });
    applyCanyonAerialHaze(this.bullseyeIronMat, uniforms, 'target-iron');

    const barrelPbr = createExplosiveBarrelPBR();
    this.extraTexs.push(barrelPbr.map, barrelPbr.bumpMap, barrelPbr.normalMap, barrelPbr.roughnessMap);
    this.barrelMat = new THREE.MeshStandardMaterial({
      map: barrelPbr.map,
      normalMap: barrelPbr.normalMap,
      normalScale: new THREE.Vector2(0.82, 0.82),
      roughnessMap: barrelPbr.roughnessMap,
      color: 0xffffff,
      emissive: 0x1e0502,
      roughness: 0.96,
      metalness: 0.42,
      envMapIntensity: 0.48,
    });
    applyCanyonAerialHaze(this.barrelMat, uniforms, 'prop-barrel-v2');

    this.barrelLidMat = new THREE.MeshStandardMaterial({
      color: 0x3b2c25,
      roughness: 0.66,
      metalness: 0.62,
      envMapIntensity: 0.48,
    });
    applyCanyonAerialHaze(this.barrelLidMat, uniforms, 'prop-barrel-lid');

    this.postMat = new THREE.MeshStandardMaterial({
      map: uniforms.planks.map,
      normalMap: uniforms.planks.normalMap,
      color: 0xc6a686,
      roughness: 0.92,
      envMapIntensity: 0.50,
    });
    applyCanyonAerialHaze(this.postMat, uniforms, 'enc-post');

    this.ropeMat = new THREE.MeshStandardMaterial({
      color: 0x9b7e58,
      roughness: 0.95,
      metalness: 0.0,
    });
    applyCanyonAerialHaze(this.ropeMat, uniforms, 'enc-rope');

    for (let i = 0; i < MAX_DUST_PUFFS; i++) {
      this.dustPuffs.push({
        active: false,
        x: 0,
        y: -9999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxLife: 1,
        startSize: 1,
        endSize: 2,
        seed: Math.random() * 100,
        alpha: 0,
        wet: false,
      });
    }
    const dustPosAttr = new THREE.BufferAttribute(this.dustPosArr, 3).setUsage(THREE.DynamicDrawUsage);
    const dustSizeAttr = new THREE.BufferAttribute(this.dustSizeArr, 1).setUsage(THREE.DynamicDrawUsage);
    const dustAlphaAttr = new THREE.BufferAttribute(this.dustAlphaArr, 1).setUsage(THREE.DynamicDrawUsage);
    const dustSeedAttr = new THREE.BufferAttribute(this.dustSeedArr, 1).setUsage(THREE.DynamicDrawUsage);
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', dustPosAttr);
    this.dustGeo.setAttribute('aSize', dustSizeAttr);
    this.dustGeo.setAttribute('aAlpha', dustAlphaAttr);
    this.dustGeo.setAttribute('aSeed', dustSeedAttr);
    const dustColor =
      path.theme.biomeId === 'himalaya'
        ? new THREE.Color(0.84, 0.90, 0.96)
        : path.theme.biomeId === 'alpine_gorge'
          ? new THREE.Color(0.46, 0.48, 0.46)
          : path.theme.groundBounceColor.clone().lerp(new THREE.Color(0.64, 0.46, 0.31), 0.55);
    const roostColor =
      path.theme.biomeId === 'himalaya'
        ? new THREE.Color(0.56, 0.62, 0.70)
        : path.theme.biomeId === 'alpine_gorge'
          ? new THREE.Color(0.15, 0.16, 0.14)
          : path.theme.groundBounceColor.clone().lerp(new THREE.Color(0.2, 0.12, 0.075), 0.7).multiplyScalar(0.62);
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: SOFT_DUST_VERT,
      fragmentShader: SOFT_DUST_FRAG,
      uniforms: {
        uSunDir: uniforms.uSunDir,
        uWetness: uniforms.uWetness ?? { value: 0 },
        uDustColor: { value: dustColor },
        uPixelsPerUnit: { value: 420 },
        uMacroLightTex: uniforms.uMacroLightTex ?? { value: null },
        uMacroLightBounds: uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) },
      },
      transparent: true,
      depthWrite: false,
    });
    // Freshly dug soil is darker than the sun-baked surface (or snowy slate in Himalaya)
    this.roost = new RoostFX(uniforms, roostColor);
    this.group.add(this.roost.points);
    const dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    dustPoints.frustumCulled = false;
    dustPoints.onBeforeRender = (renderer, _scene, camera) => {
      const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
      this.dustMat.uniforms.uPixelsPerUnit.value = camera.projectionMatrix.elements[5] * height * 0.36;
    };
    dustPoints.renderOrder = 4;
    this.group.add(dustPoints);

    // Persistent ring-buffered Tire Track Ribbon Mesh
    const trackUvArr = new Float32Array(MAX_TRACK_NODES * 2 * 2);
    for (let i = 0; i < MAX_TRACK_NODES; i++) {
      trackUvArr[i * 4] = 0;
      trackUvArr[i * 4 + 1] = 0;
      trackUvArr[i * 4 + 2] = 1;
      trackUvArr[i * 4 + 3] = 0;
    }
    this.tireTrackGeo = new THREE.BufferGeometry();
    this.tireTrackGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.trackPosArr, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.tireTrackGeo.setAttribute('uv', new THREE.BufferAttribute(trackUvArr, 2));
    this.tireTrackGeo.setAttribute(
      'aTrackMeta',
      new THREE.BufferAttribute(this.trackMetaArr, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.tireTrackGeo.setIndex(
      new THREE.BufferAttribute(this.trackIdxArr, 1).setUsage(THREE.DynamicDrawUsage)
    );
    this.tireTrackMat = new THREE.ShaderMaterial({
      vertexShader: TIRE_TRACK_VERT,
      fragmentShader: TIRE_TRACK_FRAG,
      uniforms: {
        uTime: uniforms.uTime,
        uWetness: uniforms.uWetness ?? { value: 0 },
        uSunDir: uniforms.uSunDir,
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const trackMesh = new THREE.Mesh(this.tireTrackGeo, this.tireTrackMat);
    trackMesh.frustumCulled = false;
    trackMesh.renderOrder = 2;
    this.group.add(trackMesh);

    this.group.add(this.explosionFX.group);

    this.populateWorld(uniforms);
  }

  private createCurledHatBrimGeometry(): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(0.41, 0.43, 0.032, 20, 1);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r > 0.14) {
        const edge = Math.min(1, (r - 0.14) / 0.29);
        const sideCurl = (x * x) / (r * r + 1e-4);
        const frontDip = (z * z) / (r * r + 1e-4);
        // Classic curved western Stetson roll: sweeps up on left/right sides, dips gently front & back
        pos.setY(i, y + edge * edge * (sideCurl * 0.115 - frontDip * 0.042));
      }
    }
    geo.computeVertexNormals();
    return geo;
  }

  private createCattlemanHatCrownGeometry(): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(0.156, 0.190, 0.22, 18, 4);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      const z = pos.getZ(i);
      const hFrac = THREE.MathUtils.clamp((y + 0.11) / 0.22, 0, 1);
      // Classic Western cattleman center top gutter crease + twin front pinch dimples
      const centerCrease = Math.exp(-(x * x) / 0.0032) * hFrac * hFrac;
      y -= centerCrease * 0.042;
      const frontPinch = Math.exp(-((z + 0.085) * (z + 0.085)) / 0.008) * THREE.MathUtils.smoothstep(hFrac, 0.35, 0.95);
      x *= 1.0 - frontPinch * 0.26;
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private createSplitDusterSkirtGeometry(): THREE.BufferGeometry {
    // Flared pleated Western outlaw duster skirt with front opening & subtle rear riding vent
    const geo = new THREE.CylinderGeometry(0.215, 0.335, 0.58, 18, 4, true, -Math.PI * 0.74, Math.PI * 1.48);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const hemFrac = THREE.MathUtils.clamp((0.29 - y) / 0.58, 0, 1);
      const ang = Math.atan2(x, z);
      const pleat = Math.sin(ang * 7.0) * 0.016 * hemFrac;
      const rearSweep = z > 0 ? hemFrac * hemFrac * 0.045 : 0;
      pos.setXYZ(i, x * (1.0 + pleat), y, z * (1.0 + pleat) + rearSweep);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private populateWorld(uniforms: CanyonShaderUniforms): void {
    const addGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.extraGeos.push(g);
      return g;
    };
    const addMat = <T extends THREE.Material>(m: T): T => {
      this.extraMats.push(m);
      return m;
    };

    // Pooled procedural PBR materials for Western Canyon Outlaws (3 distinct duster/bandana palettes!)
    const leatherPbr = createLeatherPBR('#3d2518', '#b8833e');
    const denimPbr = createFabricWeavePBR('#2b3648', 'rgba(170, 120, 82, 0.30)');
    const coatRustPbr = createFabricWeavePBR('#6d452c', 'rgba(176, 124, 84, 0.30)');
    const coatSlatePbr = createFabricWeavePBR('#38363a', 'rgba(154, 114, 80, 0.28)');
    const coatTanPbr = createFabricWeavePBR('#8c7050', 'rgba(162, 118, 82, 0.26)');
    const steelPbr = createBrushedSteelPBR('#2b3038');
    const walnutPbr = createWalnutGripPBR();
    [leatherPbr, denimPbr, coatRustPbr, coatSlatePbr, coatTanPbr, steelPbr, walnutPbr].forEach((p) => {
      this.extraTexs.push(p.map, p.bumpMap, p.normalMap, p.roughnessMap);
    });

    const coatMats = [coatRustPbr, coatSlatePbr, coatTanPbr].map((pbr) => {
      const m = addMat(
        createEntitySurfaceMaterial(
          {
            map: pbr.map,
            normalMap: pbr.normalMap,
            normalScale: new THREE.Vector2(0.60, 0.60),
            roughnessMap: pbr.roughnessMap,
            roughness: 0.96,
            metalness: 0.01,
            envMapIntensity: 0.40,
            side: THREE.DoubleSide,
          },
          {
            sheen: 0.22,
            sheenRoughness: 0.86,
            sheenColor: new THREE.Color(0xcfb08e),
          }
        )
      );
      applyCanyonAerialHaze(m, uniforms, 'bandit-coat');
      applyEntityCavityAO(m, 'bandit-coat-cav');
      // Subtle GPU desert-wind ripple along lower duster coat skirt hem (y < 0.78 in bandit space)
      const prevCoatCompile = m.onBeforeCompile;
      const prevCoatKey = m.customProgramCacheKey;
      m.customProgramCacheKey = () => `${prevCoatKey ? prevCoatKey.call(m) : ''}|duster-wind`;
      m.onBeforeCompile = (shader, renderer) => {
        if (prevCoatCompile) prevCoatCompile.call(m, shader, renderer);
        shader.uniforms.uTime = uniforms.uTime;
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform float uTime;`
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            {
              float skirtHem = clamp((0.86 - position.y) * 2.4, 0.0, 1.0);
              if (skirtHem > 0.01) {
                vec3 wpOrig = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
                float flutter = sin(uTime * 5.2 + wpOrig.x * 0.7 + position.x * 8.0) * 0.026
                              + cos(uTime * 3.7 + wpOrig.z * 0.6) * 0.016;
                transformed.z += flutter * skirtHem * skirtHem;
                transformed.x += flutter * 0.45 * skirtHem * skirtHem;
              }
            }`
          );
      };
      return m;
    });
    const scarfHexes = [0xb8281c, 0xc77d24, 0x8f2222];
    const scarfMats = scarfHexes.map((hex) => {
      const m = addMat(
        createEntitySurfaceMaterial(
          {
            normalMap: coatRustPbr.normalMap,
            normalScale: new THREE.Vector2(0.45, 0.45),
            color: hex,
            roughness: 0.88,
            envMapIntensity: 0.40,
          },
          {
            sheen: 0.24,
            sheenRoughness: 0.84,
            sheenColor: new THREE.Color(0xe2a88c),
          }
        )
      );
      applyCanyonAerialHaze(m, uniforms, 'bandit-scarf');
      return m;
    });

    const hatMat = addMat(
      new THREE.MeshStandardMaterial({
        map: leatherPbr.map,
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: leatherPbr.roughnessMap,
        color: 0x422a1c,
        roughness: 0.92,
        metalness: 0.04,
      })
    );
    const leatherDarkMat = addMat(
      new THREE.MeshStandardMaterial({
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.50, 0.50),
        roughnessMap: leatherPbr.roughnessMap,
        color: 0x261912,
        roughness: 0.84,
        metalness: 0.08,
      })
    );
    const pantsMat = addMat(
      createEntitySurfaceMaterial(
        {
          map: denimPbr.map,
          normalMap: denimPbr.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: denimPbr.roughnessMap,
          roughness: 0.96,
          metalness: 0.01,
          envMapIntensity: 0.38,
        },
        {
          sheen: 0.22,
          sheenRoughness: 0.86,
          sheenColor: new THREE.Color(0xb2a08c),
        }
      )
    );
    const skinMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xd49670, roughness: 0.78, metalness: 0.01, envMapIntensity: 0.38 })
    );
    const gunSteelMat = addMat(
      new THREE.MeshStandardMaterial({
        map: steelPbr.map,
        normalMap: steelPbr.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: steelPbr.roughnessMap,
        roughness: 0.46,
        metalness: 0.82,
        envMapIntensity: 0.52,
      })
    );
    const gunBrassMat = addMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4a240,
        roughness: 0.40,
        metalness: 0.82,
        envMapIntensity: 0.52,
      })
    );
    const gunWalnutMat = addMat(
      new THREE.MeshStandardMaterial({
        map: walnutPbr.map,
        normalMap: walnutPbr.normalMap,
        normalScale: new THREE.Vector2(0.70, 0.70),
        roughnessMap: walnutPbr.roughnessMap,
        roughness: 0.82,
        metalness: 0.04,
      })
    );
    const muzzleFlashMat = addMat(
      new THREE.MeshBasicMaterial({
        color: 0xffe08a,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    [hatMat, leatherDarkMat, pantsMat, skinMat, gunSteelMat, gunBrassMat, gunWalnutMat].forEach((m, i) =>
      applyCanyonAerialHaze(m, uniforms, `bandit-shared-${i}`)
    );
    applyEntityCavityAO(leatherDarkMat, 'bandit-leather');
    applyEntityCavityAO(pantsMat, 'bandit-pants');
    applyEntityCavityAO(hatMat, 'bandit-hat');

    // Pre-merged static Bandit & Lever-Action Winchester Carbine geometries (37 -> 11 draw calls per bandit!)
    const unitGeos = {
      thigh: new THREE.CapsuleGeometry(0.082, 0.30, 5, 10),
      shin: new THREE.CapsuleGeometry(0.072, 0.30, 5, 10),
      boot: new THREE.CapsuleGeometry(0.056, 0.14, 4, 8),
      pelvis: new THREE.CapsuleGeometry(0.135, 0.16, 5, 10),
      torso: new THREE.CapsuleGeometry(0.185, 0.34, 6, 12),
      coatSkirt: this.createSplitDusterSkirtGeometry(),
      collarLapel: new THREE.BoxGeometry(0.09, 0.13, 0.035),
      shoulder: new THREE.SphereGeometry(0.095, 8, 8),
      bandolier: new THREE.TorusGeometry(0.24, 0.024, 6, 16),
      belt: new THREE.TorusGeometry(0.155, 0.024, 6, 16),
      holster: new THREE.CylinderGeometry(0.038, 0.024, 0.18, 7),
      cartridge: new THREE.CylinderGeometry(0.011, 0.011, 0.052, 6),
      spur: new THREE.TorusGeometry(0.042, 0.007, 5, 10),
      buckle: new THREE.BoxGeometry(0.09, 0.06, 0.032),
      hatBrim: this.createCurledHatBrimGeometry(),
      hatCrown: this.createCattlemanHatCrownGeometry(),
      hatBand: new THREE.TorusGeometry(0.186, 0.016, 6, 16),
      armUpper: new THREE.CapsuleGeometry(0.058, 0.22, 5, 8),
      armFore: new THREE.CapsuleGeometry(0.050, 0.22, 5, 8),
      hand: new THREE.SphereGeometry(0.048, 8, 8),
      stock: new THREE.BoxGeometry(0.056, 0.115, 0.34),
      buttPlate: new THREE.BoxGeometry(0.058, 0.118, 0.018),
      receiver: new THREE.BoxGeometry(0.052, 0.088, 0.20),
      barrel: new THREE.CylinderGeometry(0.017, 0.019, 0.64, 8),
      magTube: new THREE.CylinderGeometry(0.013, 0.013, 0.56, 7),
      barrelBand: new THREE.BoxGeometry(0.038, 0.058, 0.024),
      forend: new THREE.CapsuleGeometry(0.028, 0.22, 4, 8),
      leverLoop: new THREE.TorusGeometry(0.034, 0.008, 6, 10),
      sight: new THREE.BoxGeometry(0.010, 0.024, 0.020),
    };
    unitGeos.pelvis.rotateZ(Math.PI * 0.5);
    unitGeos.boot.rotateX(Math.PI * 0.5);
    unitGeos.belt.rotateX(Math.PI * 0.5);
    unitGeos.spur.rotateX(Math.PI * 0.5);
    unitGeos.hatBand.rotateX(Math.PI * 0.5);
    unitGeos.barrel.rotateX(Math.PI * 0.5);
    unitGeos.magTube.rotateX(Math.PI * 0.5);
    unitGeos.forend.rotateX(Math.PI * 0.5);
    unitGeos.leverLoop.rotateY(Math.PI * 0.5);

    const bDummy = new THREE.Object3D();
    const partAt = (
      geo: THREE.BufferGeometry,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1
    ): GeometryPartSpec => {
      bDummy.position.set(px, py, pz);
      bDummy.rotation.set(rx, ry, rz);
      bDummy.scale.set(sx, sy, sz);
      bDummy.updateMatrix();
      return { geo, matrix: bDummy.matrix.clone() };
    };

    const pantsParts: GeometryPartSpec[] = [
      partAt(unitGeos.thigh, -0.145, 0.72, -0.03, 0.14, 0, -0.08),
      partAt(unitGeos.thigh, 0.145, 0.72, 0.03, -0.14, 0, 0.08),
      partAt(unitGeos.pelvis, 0, 0.94, 0),
    ];
    const leatherParts: GeometryPartSpec[] = [
      partAt(unitGeos.shin, -0.175, 0.34, -0.07, -0.06, 0, 0),
      partAt(unitGeos.shin, 0.175, 0.34, 0.07, 0.06, 0, 0),
      partAt(unitGeos.boot, -0.18, 0.08, -0.12),
      partAt(unitGeos.boot, 0.18, 0.08, 0.02),
      partAt(unitGeos.belt, 0, 0.99, 0, 0, 0, 0, 1.25, 0.92, 1.0),
      partAt(unitGeos.holster, 0.22, 0.88, -0.02, 0.20, 0, -0.10),
      partAt(unitGeos.bandolier, 0, 1.26, 0, 0.22, 0.08, 0.78, 1.06, 1.05, 0.72),
      partAt(unitGeos.hatBand, 0, 1.86, 0, 0, 0, 0, 0.94, 1.10, 1.0),
    ];
    const brassGearParts: GeometryPartSpec[] = [
      partAt(unitGeos.buckle, 0, 0.99, -0.17),
      partAt(unitGeos.spur, -0.18, 0.07, -0.02),
      partAt(unitGeos.spur, 0.18, 0.07, 0.12),
    ];
    for (let c = -2; c <= 2; c++) {
      brassGearParts.push(partAt(unitGeos.cartridge, c * 0.055, 1.26 + c * 0.052, -0.175, 0, 0, -0.68));
    }
    const coatBodyParts: GeometryPartSpec[] = [
      partAt(unitGeos.torso, 0, 1.24, 0, 0, 0, 0, 1.16, 1.0, 0.80),
      partAt(unitGeos.coatSkirt, 0, 0.82, 0.02),
      partAt(unitGeos.collarLapel, -0.11, 1.48, -0.11, -0.22, 0.28, -0.25),
      partAt(unitGeos.collarLapel, 0.11, 1.48, -0.11, -0.22, -0.28, 0.25),
      partAt(unitGeos.shoulder, -0.24, 1.44, 0),
      partAt(unitGeos.shoulder, 0.24, 1.44, 0),
    ];
    const hatParts: GeometryPartSpec[] = [
      partAt(unitGeos.hatBrim, 0, 1.83, -0.01, 0.08, 0, 0),
      partAt(unitGeos.hatCrown, 0, 1.94, 0, 0, 0, 0, 0.92, 1.0, 1.08),
    ];
    const armsCoatParts: GeometryPartSpec[] = [
      partAt(unitGeos.armUpper, 0.24, -0.08, -0.08, Math.PI * 0.5 + 0.55, 0, -0.18),
      partAt(unitGeos.armFore, 0.18, -0.14, -0.24, Math.PI * 0.5 - 0.15, 0.35, 0),
      partAt(unitGeos.armUpper, -0.22, -0.09, -0.14, Math.PI * 0.5 + 0.32, -0.35, 0.20),
      partAt(unitGeos.armFore, -0.04, -0.12, -0.40, Math.PI * 0.5 - 0.08, -0.58, 0),
    ];
    const handsParts: GeometryPartSpec[] = [
      partAt(unitGeos.hand, 0.14, -0.11, -0.34),
      partAt(unitGeos.hand, 0.10, -0.09, -0.54),
    ];
    const rifleWoodParts: GeometryPartSpec[] = [
      partAt(unitGeos.stock, 0, -0.02, 0.24, 0.08, 0, 0),
      partAt(unitGeos.forend, 0, 0.010, -0.24),
    ];
    const rifleSteelParts: GeometryPartSpec[] = [
      partAt(unitGeos.leverLoop, 0, -0.048, 0.03),
      partAt(unitGeos.barrel, 0, 0.036, -0.40),
      partAt(unitGeos.magTube, 0, 0.008, -0.36),
    ];
    const rifleBrassParts: GeometryPartSpec[] = [
      partAt(unitGeos.receiver, 0, 0.015, 0.0),
      partAt(unitGeos.buttPlate, 0, -0.032, 0.415, 0.08, 0, 0),
      partAt(unitGeos.barrelBand, 0, 0.022, -0.34),
      partAt(unitGeos.sight, 0, 0.062, -0.68),
    ];

    const banditGeos = {
      lowerPants: addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(pantsParts))),
      leatherGear: addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(leatherParts))),
      brassGear: addGeo(mergeTransformedGeometries(brassGearParts)),
      coatBody: addGeo(
        bakeCavityOcclusionAttribute(mergeTransformedGeometries(coatBodyParts), {
          creviceStrength: 0.42,
          undersideStrength: 0.34,
        })
      ),
      hat: addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(hatParts))),
      scarfMask: addGeo(new THREE.CylinderGeometry(0.145, 0.175, 0.14, 10)),
      head: addGeo(new THREE.SphereGeometry(0.162, 12, 10)),
      armsCoat: addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(armsCoatParts))),
      hands: addGeo(mergeTransformedGeometries(handsParts)),
      rifleWood: addGeo(mergeTransformedGeometries(rifleWoodParts)),
      rifleSteel: addGeo(mergeTransformedGeometries(rifleSteelParts)),
      rifleBrass: addGeo(mergeTransformedGeometries(rifleBrassParts)),
      flash: addGeo(new THREE.OctahedronGeometry(0.18, 0)),
    };
    Object.values(unitGeos).forEach((ug) => ug.dispose());

    const banditPalette = {
      coatMats,
      scarfMats,
      hatMat,
      leatherDarkMat,
      pantsMat,
      skinMat,
      gunSteelMat,
      gunBrassMat,
      gunWalnutMat,
      muzzleFlashMat,
    };

    const isInsideJumpGap = (sCheck: number): boolean =>
      this.path.jumpCrossings.some((jc) => sCheck > jc.sTakeoff - 4 && sCheck < jc.sLand + 4);

    let banditIdx = 0;
    let encIdx = 0;
    for (const enc of this.path.encounters) {
      const encHash = mixedHash(`${this.path.seed}-skeet-${encIdx++}`);
      // 1. Aerial Hanging Target for mid-jump / mid-drop / bridge shooting (hangs 5m up, so don't shove past ground washouts/spines!)
      if (enc.hasAerialTarget) {
        const sTarget = THREE.MathUtils.clamp(
          enc.sCenter - this.rng.range(2, 6),
          28,
          this.path.totalLength - 65
        );
        const ps = this.path.samplePath(sTarget, enc.branch);
        const sideD = ps.onBridge
          ? this.rng.range(-0.9, 0.9)
          : this.rng.chance(0.5)
            ? -ps.halfWidth * 0.72
            : ps.halfWidth * 0.88;
        const heightOffset = ps.onBridge ? this.rng.range(3.2, 4.8) : this.rng.range(4.2, 6.8);
        // Gallery encounters launch the plate across the trail as the rider closes in (hash, not rng: draw order is untouched)
        const skeet = enc.targetCount >= 2 && !ps.onBridge && encHash < 0.5;
        this.spawnBullseye(sTarget, sideD, ps.ledgeY + heightOffset, true, ps, skeet ? -sideD : undefined);
      }

      // 2. Roadside Bullseye Targets
      for (let t = 0; t < enc.targetCount; t++) {
        const spot = enc.targetSpots?.[t];
        const st = spot?.s ?? this.path.clearOfHazards(enc.sCenter + this.rng.range(-10, 14), enc.branch);
        const ps = this.path.samplePath(st, enc.branch);
        if (ps.onBridge || isInsideJumpGap(st)) continue;
        const side = t % 2 === 0 ? -1 : 1;
        const d = spot?.d ?? side * (ps.halfWidth * this.rng.range(0.68, 0.90));
        const gY = this.path.getSurfaceInfo(st, d, undefined, enc.branch).groundY;
        this.spawnBullseye(st, d, gY + 1.9, false, ps);
      }

      // 3. Explosive Corrugated Steel Fuel Drums
      if (enc.barrelSpots && enc.barrelSpots.length > 0) {
        for (const spot of enc.barrelSpots) {
          const ps = this.path.samplePath(spot.s, enc.branch);
          if (ps.onBridge || isInsideJumpGap(spot.s)) continue;
          const gY = this.path.getSurfaceInfo(spot.s, spot.d, undefined, enc.branch).groundY;
          this.spawnBarrel(spot.s, spot.d, gY + 0.68, ps);
        }
      } else {
        for (let b = 0; b < enc.barrelCount; b++) {
          const sb = this.path.clearOfHazards(enc.sCenter + this.rng.range(-5, 9), enc.branch);
          const ps = this.path.samplePath(sb, enc.branch);
          if (ps.onBridge || isInsideJumpGap(sb)) continue;
          const d = this.rng.range(-ps.halfWidth * 0.65, ps.halfWidth * 0.65);
          const gY = this.path.getSurfaceInfo(sb, d, undefined, enc.branch).groundY;
          this.spawnBarrel(sb, d, gY + 0.68, ps);
        }
      }

      // 4. Armed Canyon Bandits (respects user's Enemies ON/OFF customization toggle!)
      if (this.enemiesEnabled) {
        for (let i = 0; i < enc.banditCount; i++) {
          const sb = this.path.clearOfHazards(enc.sCenter + (i - 0.5) * this.rng.range(5, 11), enc.branch);
          const ps = this.path.samplePath(sb, enc.branch);
          if (ps.onBridge || isInsideJumpGap(sb)) continue;
          const onLeftPerch = this.rng.chance(0.55);
          const d = onLeftPerch
            ? -ps.halfWidth + this.rng.range(0.45, 1.35)
            : ps.halfWidth - this.rng.range(0.45, 1.35);
          const gY = this.path.getSurfaceInfo(sb, d, undefined, enc.branch).groundY;
          this.spawnBandit(sb, d, gY, ps, enc.branch, banditIdx++, banditPalette, banditGeos);
        }
      }
    }

    this.totalTargetsAndBandits = this.bullseyes.length + this.bandits.length;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.extraGeos.push(g);
    return g;
  }

  private spawnBullseye(
    s: number,
    d: number,
    y: number,
    isAerial: boolean,
    ps: ReturnType<CanyonPath['samplePath']>,
    skeetToD?: number
  ): void {
    const id = this.nextId++;
    const g = new THREE.Group();
    const wx = ps.trailPos.x + ps.right2D.x * d;
    const wz = ps.trailPos.z + ps.right2D.z * d;
    g.position.set(wx, y, wz);
    g.rotation.y = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);

    const plate = new THREE.Mesh(this.bullseyeGeo, [
      this.bullseyeSideMat,
      this.bullseyeMat,
      this.bullseyeMat,
    ]);
    plate.castShadow = true;
    plate.receiveShadow = true;

    const rim = new THREE.Mesh(this.bullseyeRimGeo, this.bullseyeIronMat);
    rim.castShadow = true;
    plate.add(rim);
    g.add(plate);

    if (!isAerial) {
      const post = new THREE.Mesh(this.postGeo, this.postMat);
      post.position.set(0, -1.25, 0);
      post.castShadow = true;
      g.add(post);
    } else if (ps.onBridge && ps.onBridge.style === 'rope_suspension') {
      const railSpan = ps.onBridge.deckHalfWidth + 0.14;
      const uNorm = THREE.MathUtils.clamp((s - ps.onBridge.sStart) / Math.max(1, ps.onBridge.sEnd - ps.onBridge.sStart), 0, 1);
      const cableHAtS = ps.ledgeY + 1.35 + (5.6 - 1.35) * Math.pow(2 * uNorm - 1, 2);
      const topAnchorY = Math.max(y + 1.12, cableHAtS);
      const relAnchorY = topAnchorY - y;
      const deckRelY = ps.ledgeY - 0.18 - y;

      const leftX = -railSpan - d;
      const rightX = railSpan - d;
      const spanW = rightX - leftX;
      const midX = (leftX + rightX) * 0.5;
      const braceGeo = this.trackGeo(new THREE.BoxGeometry(0.68, 0.085, 0.085));
      const clampGeo = this.trackGeo(new THREE.BoxGeometry(0.16, 0.13, 0.16));
      for (const side of [-1, 1]) {
        const localX = side * railSpan - d;
        const postH = Math.max(1.2, relAnchorY - deckRelY);
        const stMesh = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.056, 0.074, postH, 7)),
          this.postMat
        );
        stMesh.position.set(localX, deckRelY + postH * 0.5, 0);
        stMesh.castShadow = true;
        stMesh.receiveShadow = true;
        g.add(stMesh);

        const brace = new THREE.Mesh(braceGeo, this.postMat);
        brace.position.set(localX - side * 0.24, relAnchorY - 0.24, 0);
        brace.rotation.z = -side * Math.PI * 0.25;
        brace.castShadow = true;
        g.add(brace);

        const clamp = new THREE.Mesh(clampGeo, this.bullseyeIronMat);
        clamp.position.set(localX, ps.ledgeY + 1.05 - y, 0);
        g.add(clamp);
      }

      const crossBeam = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(spanW + 0.45, 0.11, 0.11)),
        this.postMat
      );
      crossBeam.position.set(midX, relAnchorY, 0);
      crossBeam.castShadow = true;
      g.add(crossBeam);

      const slingLen = Math.max(0.20, relAnchorY - 0.88);
      const sling = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.024, 0.024, slingLen, 5)),
        this.ropeMat
      );
      sling.position.set(0, 0.88 + slingLen * 0.5, 0);
      g.add(sling);

      const hook = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.14, 6)),
        this.bullseyeIronMat
      );
      hook.position.set(0, 0.90, 0);
      g.add(hook);
    } else {
      const poleSide = d >= 0 ? 1 : -1;
      const poleOffX = poleSide * 2.1;
      const heightAboveGround = Math.max(2.6, y - ps.ledgeY);
      const mastH = heightAboveGround + 1.65;
      const mast = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.085, 0.12, mastH, 6)),
        this.postMat
      );
      mast.position.set(poleOffX, 1.45 - mastH * 0.5, 0);
      mast.castShadow = true;

      const jib = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(Math.abs(poleOffX) + 0.55, 0.14, 0.14)),
        this.postMat
      );
      jib.position.set(poleOffX * 0.5, 1.35, 0);
      jib.castShadow = true;

      const hangRope = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.55, 5)),
        this.ropeMat
      );
      hangRope.position.set(0, 1.08, 0);

      g.add(mast, jib, hangRope);
    }

    const shadowCasters: THREE.Object3D[] = [];
    g.traverse((ch) => {
      if (ch.castShadow) shadowCasters.push(ch);
    });
    this.group.add(g);

    const target: ShootableTarget = {
      id,
      kind: 'bullseye',
      worldPos: new THREE.Vector3(wx, y, wz),
      radius: 1.05,
      active: true,
    };
    this.activeTargets.push(target);
    this.bullseyes.push({
      id,
      s,
      group: g,
      plate,
      shadowCasters,
      inShadow: true,
      target,
      alive: true,
      isAerial,
      swayPhase: this.path.rng.range(0, Math.PI * 2),
      skeet:
        skeetToD === undefined
          ? null
          : {
              phase: 0,
              t: 0,
              from: g.position.clone(),
              to: new THREE.Vector3(
                ps.trailPos.x + ps.right2D.x * skeetToD,
                y - 2.5,
                ps.trailPos.z + ps.right2D.z * skeetToD
              ),
            },
    });
  }

  /** Launches, flies and retires clay-pigeon plates; allocation free. */
  private stepSkeet(b: BullseyeEntity, riderDelta: number, dt: number, time: number): void {
    const sk = b.skeet;
    if (!sk || !b.alive) return;
    if (sk.phase === 0) {
      if (riderDelta > 55 && riderDelta < 95) {
        sk.phase = 1;
        b.target.moving = true;
      }
      return;
    }
    if (sk.phase === 2) return;
    sk.t += dt / SKEET_FLIGHT;
    const u = Math.min(1, sk.t);
    const pos = b.group.position;
    pos.lerpVectors(sk.from, sk.to, u);
    pos.y += SKEET_APEX * 4 * u * (1 - u);
    b.target.worldPos.copy(pos);
    b.plate.rotation.z = time * 14;
    if (sk.t >= 1) {
      sk.phase = 2;
      b.target.moving = false;
      b.target.active = false;
      b.group.visible = false;
    }
  }

  private spawnBarrel(
    s: number,
    d: number,
    y: number,
    ps: ReturnType<CanyonPath['samplePath']>
  ): void {
    const id = this.nextId++;
    const wx = ps.trailPos.x + ps.right2D.x * d;
    const wz = ps.trailPos.z + ps.right2D.z * d;

    const drumGroup = new THREE.Group();
    drumGroup.position.set(wx, y, wz);
    drumGroup.rotation.y = this.path.rng.range(0, Math.PI * 2);

    const body = new THREE.Mesh(this.barrelGeo, this.barrelMat);
    body.castShadow = true;
    body.receiveShadow = true;

    const trim = new THREE.Mesh(this.barrelTrimGeo, this.barrelLidMat);
    const caps = new THREE.Mesh(this.barrelCapsGeo, this.bullseyeIronMat);
    drumGroup.add(body, trim, caps);

    this.group.add(drumGroup);

    const target: ShootableTarget = {
      id,
      kind: 'barrel',
      worldPos: new THREE.Vector3(wx, y, wz),
      radius: 0.88,
      active: true,
    };
    this.activeTargets.push(target);
    this.barrels.push({
      id,
      s,
      groundY: y - 0.68,
      mesh: drumGroup,
      bodyMesh: body,
      inShadow: true,
      target,
      alive: true,
    });
  }

  private spawnBandit(
    s: number,
    d: number,
    y: number,
    ps: ReturnType<CanyonPath['samplePath']>,
    branch: PathBranch,
    variantIndex: number,
    palette: {
      coatMats: THREE.Material[];
      scarfMats: THREE.Material[];
      hatMat: THREE.Material;
      leatherDarkMat: THREE.Material;
      pantsMat: THREE.Material;
      skinMat: THREE.Material;
      gunSteelMat: THREE.Material;
      gunBrassMat: THREE.Material;
      gunWalnutMat: THREE.Material;
      muzzleFlashMat: THREE.Material;
    },
    geos: Record<string, THREE.BufferGeometry>
  ): void {
    const id = this.nextId++;
    const wx = ps.trailPos.x + ps.right2D.x * d;
    const wz = ps.trailPos.z + ps.right2D.z * d;

    const variant = pickBanditVariant(
      this.path.seed,
      variantIndex,
      this.path.theme.biomeId,
      this.path.theme.weatherId
    );
    const vc = BANDIT_VARIANTS[variant];
    const coatMat = palette.coatMats[(vc.coat >= 0 ? vc.coat : variantIndex) % palette.coatMats.length];
    const scarfMat = palette.scarfMats[variantIndex % palette.scarfMats.length];

    const g = new THREE.Group();
    g.position.set(wx, y, wz);
    // Face back up the trail toward incoming rider (local -Z faces aim target)
    g.rotation.y = Math.atan2(ps.tangent2D.x, ps.tangent2D.z);

    // 1. Batched static bandit body meshes (1 draw call per shared material!)
    const lowerPants = new THREE.Mesh(geos.lowerPants, palette.pantsMat);
    lowerPants.castShadow = true;

    const leatherGear = new THREE.Mesh(geos.leatherGear, palette.leatherDarkMat);
    leatherGear.castShadow = true;

    const brassGear = new THREE.Mesh(geos.brassGear, palette.gunBrassMat);

    const coatBody = new THREE.Mesh(geos.coatBody, coatMat);
    coatBody.castShadow = true;

    const scarfMask = new THREE.Mesh(geos.scarfMask, scarfMat);
    scarfMask.position.set(0, 1.56, -0.02);

    const head = new THREE.Mesh(geos.head, palette.skinMat);
    head.position.set(0, 1.71, 0);
    head.castShadow = true;

    const hat = new THREE.Mesh(geos.hat, palette.hatMat);
    hat.castShadow = true;

    // 2. Articulated Two-Handed Aiming Pivot + Batched Lever-Action Winchester Carbine
    const armsPivot = new THREE.Group();
    armsPivot.position.set(0, 1.38, -0.04);

    const armsCoat = new THREE.Mesh(geos.armsCoat, coatMat);
    armsCoat.castShadow = true;
    const hands = new THREE.Mesh(geos.hands, palette.leatherDarkMat);

    const rifleGroup = new THREE.Group();
    rifleGroup.position.set(0.14, -0.06, -0.36);

    const rifleWood = new THREE.Mesh(geos.rifleWood, palette.gunWalnutMat);
    rifleWood.castShadow = true;
    const rifleSteel = new THREE.Mesh(geos.rifleSteel, palette.gunSteelMat);
    rifleSteel.castShadow = true;
    const rifleBrass = new THREE.Mesh(geos.rifleBrass, palette.gunBrassMat);

    const muzzleAnchor = new THREE.Object3D();
    muzzleAnchor.position.set(0, 0.036, -0.74);

    const muzzleFlash = new THREE.Mesh(geos.flash, palette.muzzleFlashMat);
    muzzleFlash.position.copy(muzzleAnchor.position);
    muzzleFlash.visible = false;

    rifleGroup.add(rifleWood, rifleSteel, rifleBrass, muzzleAnchor, muzzleFlash);
    armsPivot.add(armsCoat, hands, rifleGroup);

    g.add(lowerPants, leatherGear, brassGear, coatBody, scarfMask, head, hat, armsPivot);
    const shadowCasters: THREE.Object3D[] = [
      lowerPants,
      leatherGear,
      coatBody,
      head,
      hat,
      armsCoat,
      rifleWood,
      rifleSteel,
    ];
    this.group.add(g);

    // Telegraph laser/glint sightline (tracked for clean VRAM disposal + shared pooled materials)
    const lineGeo = this.trackGeo(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()])
    );
    const aimLine = new THREE.Line(lineGeo, this.aimLineAmberMat);
    aimLine.visible = false;
    aimLine.frustumCulled = false;
    this.group.add(aimLine);

    const headTarget: ShootableTarget = {
      id,
      kind: 'bandit_head',
      worldPos: new THREE.Vector3(wx, y + 1.76, wz),
      radius: 0.48,
      active: true,
    };
    const bodyTarget: ShootableTarget = {
      id,
      kind: 'bandit_body',
      worldPos: new THREE.Vector3(wx, y + 1.15, wz),
      radius: 0.68,
      active: true,
    };

    this.activeTargets.push(headTarget, bodyTarget);
    this.bandits.push({
      id,
      s,
      branch,
      group: g,
      armsPivot,
      muzzleAnchor,
      muzzleFlash,
      headTarget,
      bodyTarget,
      variant,
      hp: 1,
      alive: true,
      dying: false,
      deathVel: new THREE.Vector3(),
      aimTimer: 0,
      cooldown: this.path.rng.range(0.2, 0.7),
      recoil: 0,
      muzzleFlashTimer: 0,
      idlePhase: this.path.rng.range(0, Math.PI * 2),
      aimLine,
      gunMuzzle: new THREE.Vector3(wx, y + 1.34, wz),
      spawnPos: new THREE.Vector3(wx, y, wz),
      spawnRotY: g.rotation.y,
      hitFlashTimer: 0,
      shadowCasters,
      inShadow: true,
    });
  }

  /** Restores targets, explosive drums, and canyon bandits for the next lap on a circuit run. */
  resetForNextLap(): void {
    this.pendingChainBlasts.length = 0;
    while (this.enemyBullets.length > 0) this.retireBullet(this.enemyBullets.length - 1);
    while (this.sticks.length > 0) this.retireStick(this.sticks.length - 1);

    for (const b of this.bullseyes) {
      b.alive = true;
      b.target.active = true;
      b.group.visible = true;
      if (b.skeet) {
        b.skeet.phase = 0;
        b.skeet.t = 0;
        b.target.moving = false;
        b.group.position.copy(b.skeet.from);
        b.target.worldPos.copy(b.skeet.from);
      }
    }
    for (const br of this.barrels) {
      br.alive = true;
      br.target.active = true;
      br.mesh.visible = true;
    }
    for (const bandit of this.bandits) {
      bandit.alive = true;
      bandit.dying = false;
      bandit.hp = 1;
      bandit.aimTimer = 0;
      bandit.cooldown = 0.4;
      bandit.recoil = 0;
      bandit.muzzleFlashTimer = 0;
      bandit.muzzleFlash.visible = false;
      bandit.aimLine.visible = false;
      bandit.group.position.copy(bandit.spawnPos);
      bandit.group.rotation.set(0, bandit.spawnRotY, 0);
      bandit.group.visible = true;
      bandit.headTarget.active = true;
      bandit.bodyTarget.active = true;
    }
  }

  /** Lets moving enemies that live elsewhere (outlaw riders) be shot like any other target. */
  addExternalTarget(
    target: ShootableTarget,
    onHit: (headshot: boolean, airborne: boolean, blast?: boolean) => void
  ): void {
    this.activeTargets.push(target);
    this.externalTargets.set(target, onHit);
  }

  removeExternalTarget(target: ShootableTarget): void {
    const i = this.activeTargets.indexOf(target);
    if (i >= 0) this.activeTargets.splice(i, 1);
    this.externalTargets.delete(target);
  }

  bumpCombo(amount = 1): void {
    this.tricks.bumpMultiplier(amount);
  }

  /** Sends a dodgeable tracer round at the rider, leading them by how far it has to fly. */
  fireAtRider(
    muzzle: THREE.Vector3,
    riderChest: THREE.Vector3,
    riderVel: THREE.Vector3,
    originS = 0,
    assisted = false,
    cfg: BanditVariantConfig = BANDIT_VARIANTS.rifle
  ): void {
    const projSpeed = cfg.projSpeed;
    const travelT = Math.min(0.65, muzzle.distanceTo(riderChest) / projSpeed) * 0.55;
    const aimSpot = this.tmpAimSpot.copy(riderChest).addScaledVector(riderVel, travelT);
    const baseX = aimSpot.x;
    const baseY = aimSpot.y;
    const baseZ = aimSpot.z;
    for (let p = 0; p < cfg.pellets; p++) {
      aimSpot.set(baseX, baseY, baseZ);
      // Sideways scatter would eat into the miss margin below (a shotgun's 1.3 m reached the rider), so it skips assist
      if (!assisted) aimSpot.x += (Math.random() - 0.5) * cfg.jitterX;
      aimSpot.y += (Math.random() - 0.5) * cfg.jitterY;
      if (assisted) {
        // An Auto Steering rider cannot dodge, so the round passes 2-3.5 m to one side of the line
        const dx = aimSpot.x - muzzle.x;
        const dz = aimSpot.z - muzzle.z;
        const k = (this.shotRng.chance(0.5) ? 1 : -1) * this.shotRng.range(2, 3.5) / (Math.hypot(dx, dz) || 1);
        aimSpot.x += -dz * k;
        aimSpot.z += dx * k;
      }
      const dir = aimSpot.sub(muzzle).normalize();

      let eb = this.bulletPool.pop();
      if (!eb) {
        const mesh = new THREE.Mesh(this.bulletGeo, this.bulletMat);
        this.group.add(mesh);
        eb = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), mesh, life: 0, s: 0, whizzed: false, damage: 0 };
      }
      eb.mesh.visible = true;
      eb.mesh.position.copy(muzzle);
      this.tmpBulletLook.copy(muzzle).add(dir);
      eb.mesh.lookAt(this.tmpBulletLook);
      eb.pos.copy(muzzle);
      eb.vel.copy(dir).multiplyScalar(projSpeed);
      eb.life = 2.2;
      eb.s = originS;
      eb.whizzed = false;
      eb.damage = cfg.damage;
      this.enemyBullets.push(eb);
    }
  }

  /** A lobber's throw: the stick lands where the rider will be when the fuse runs out. */
  private lobDynamite(
    hand: THREE.Vector3,
    riderChest: THREE.Vector3,
    riderVel: THREE.Vector3,
    assisted: boolean,
    cfg: BanditVariantConfig
  ): void {
    const dist = hand.distanceTo(riderChest);
    const flight = THREE.MathUtils.clamp(dist / 30, 0.55, 1.25);
    const fuse = Math.max(cfg.fuse, flight + 0.4);
    let st = this.stickPool.pop();
    if (!st) {
      const mesh = new THREE.Group();
      const body = new THREE.Mesh(this.stickGeo, this.stickMat);
      body.rotation.z = Math.PI / 2;
      body.castShadow = true;
      const spark = new THREE.Mesh(this.sparkGeo, this.sparkMat);
      spark.position.x = 0.3;
      mesh.add(body, spark);
      this.group.add(mesh);
      // Auto-aim takes a stick in flight over the bandits (0.5), same as the Outlaw Riders' dynamite
      const target: ShootableTarget = { id: this.nextStickId--, kind: 'bullseye', priority: 0.9, worldPos: new THREE.Vector3(), radius: 0.68, active: false };
      st = { mesh, spark, target, from: new THREE.Vector3(), to: new THREE.Vector3(), age: 0, flight: 0, fuse: 0, arc: 0, damage: 0 };
      const stick = st;
      this.externalTargets.set(target, (_headshot, airborne) => this.shootStick(stick, airborne));
    }
    const to = st.to.copy(riderChest).addScaledVector(riderVel, fuse);
    to.y -= 1.15 - 0.12;
    to.x += (Math.random() - 0.5) * cfg.jitterX;
    to.z += (Math.random() - 0.5) * cfg.jitterX;
    if (assisted) {
      // Auto Steering cannot swerve, so the stick lands 4-5.5 m off its line
      const sp = Math.hypot(riderVel.x, riderVel.z) || 1;
      const k = (this.shotRng.chance(0.5) ? 1 : -1) * this.shotRng.range(4, 5.5) / sp;
      to.x += -riderVel.z * k;
      to.z += riderVel.x * k;
    }
    st.from.copy(hand);
    st.age = 0;
    st.flight = flight;
    st.fuse = fuse;
    st.arc = 2.2 + dist * 0.12;
    st.damage = cfg.damage;
    st.mesh.position.copy(hand);
    st.mesh.visible = true;
    st.target.worldPos.copy(hand);
    st.target.active = true;
    this.activeTargets.push(st.target);
    this.sticks.push(st);
  }

  /** Shot before it went off: it blows up in the air, harmlessly. */
  private shootStick(st: LobbedStick, airborne: boolean): void {
    const i = this.sticks.indexOf(st);
    if (i < 0) return;
    this.explodeAt(st.mesh.position, st.to.y - 0.12);
    this.tricks.bumpMultiplier(1);
    this.tricks.pushCallout(airborne ? 'AIRBORNE DYNAMITE SHOT' : 'MID-AIR DYNAMITE', airborne ? 650 : 500, 'bonus', true);
    // handlePlayerShotHit hands this result back to the caller, which plays the bang
    const res = this.shotResult;
    res.barrelExploded = true;
    res.explosionShake = 0.5;
    res.explosionPos = st.mesh.position;
    this.retireStick(i);
  }

  private retireStick(i: number): void {
    const st = this.sticks[i];
    st.mesh.visible = false;
    st.target.active = false;
    const ti = this.activeTargets.indexOf(st.target);
    if (ti >= 0) this.activeTargets.splice(ti, 1);
    this.stickPool.push(st);
    const last = this.sticks.pop()!;
    if (i < this.sticks.length) this.sticks[i] = last;
  }

  /** Takes live round `i` out of flight (swap-remove, so callers walk the list backwards). */
  private retireBullet(i: number): void {
    const eb = this.enemyBullets[i];
    eb.mesh.visible = false;
    this.bulletPool.push(eb);
    const last = this.enemyBullets.pop()!;
    if (i < this.enemyBullets.length) this.enemyBullets[i] = last;
  }

  handlePlayerShotHit(
    hit: ShotHitResult,
    isAirborne: boolean,
    obstacles?: WorldObstacleIndex,
    tricksOverride?: TrickSystem,
    ownerPlayerIdx?: number
  ): EncounterUpdateResult {
    const tricks = tricksOverride ?? this.tricks;
    // Reused every shot: callers read it before the next hit
    const res = this.shotResult;
    res.explosionShake = 0;
    res.targetHitCombo = false;
    res.barrelExploded = false;
    res.explosionPos = undefined;

    const t = hit.hitTarget;
    if (!t.active) return res;

    const external = this.externalTargets.get(t);
    if (external) {
      this.spawnBurst(hit.hitPoint, 8, t.kind === 'barrel' ? 0xffa638 : 0xd94b2b, 5.5);
      external(t.kind === 'bandit_head', isAirborne);
      res.targetHitCombo = true;
      return res;
    }

    if (t.kind === 'bullseye') {
      const b = this.bullseyes.find((x) => x.id === t.id);
      if (b && b.alive) {
        b.alive = false;
        b.target.active = false;
        b.group.visible = false;
        this.targetsHit++;
        tricks.bumpMultiplier(1);
        const clay = b.skeet?.phase === 1;
        const pts = clay ? (isAirborne ? 600 : 250) : isAirborne ? 350 : 150;
        const label = clay ? (isAirborne ? 'AIRBORNE CLAY PIGEON' : 'CLAY PIGEON') : isAirborne ? 'AIRBORNE DEADEYE' : 'BULLSEYE';
        tricks.pushCallout(label, pts, 'target', true);
        this.spawnBurst(hit.hitPoint, 10, 0xf2522e, 7.5);
        res.targetHitCombo = true;
      }
      return res;
    }

    if (t.kind === 'barrel') {
      const br = this.barrels.find((x) => x.id === t.id);
      if (br && br.alive) {
        this.detonateBarrel(br, obstacles, false, tricks, ownerPlayerIdx);
        res.explosionShake = 0.82;
        res.barrelExploded = true;
        res.explosionPos = br.mesh.position.clone();
        res.targetHitCombo = true;
      }
      return res;
    }

    if (t.kind === 'bandit_head' || t.kind === 'bandit_body') {
      const bandit = this.bandits.find((x) => x.id === t.id);
      if (bandit && bandit.alive) {
        // A critical roll on an auto-aimed body shot found the vital spot: it pays as a headshot
        const headshot = t.kind === 'bandit_head' || Boolean(hit.critical);
        this.killBandit(bandit, headshot, isAirborne, hit.hitPoint, tricks);
        res.targetHitCombo = true;
      }
    }

    return res;
  }

  private detonateBarrel(
    br: BarrelEntity,
    obstacles?: WorldObstacleIndex,
    isChain = false,
    tricksOverride?: TrickSystem,
    ownerPlayerIdx?: number
  ): void {
    const tricks = tricksOverride ?? this.tricks;
    if (!br.alive) return;
    br.alive = false;
    br.target.active = false;
    br.mesh.visible = false;

    const origin = br.mesh.position.clone();
    const blastOrigin = new THREE.Vector3(origin.x, origin.y + 0.55, origin.z);
    tricks.bumpMultiplier(1);
    tricks.pushCallout(isChain ? 'CHAIN BLAST' : 'BARREL BLAST', isChain ? 400 : 300, 'bonus', true);

    // Multi-stage volumetric FBM fireball, HDR core flash, dual 3D shockwave dome + ground ring, embers & shrapnel
    this.explosionFX.spawnExplosion(origin, br.groundY, (x, y, z, vx, vy, vz, s0, s1, ml, a) => {
      this.emitSoftDustPuff(x, y, z, vx, vy, vz, s0, s1, ml, a);
    });

    // Breach any destructible Powder Quarry barricades within blast radius (11.5m)!
    for (const bar of this.path.layout.barricades) {
      if (this.path.breachedBarricades.has(bar.id)) continue;
      const barPs = this.path.samplePath(bar.s, 'main');
      const barPos = this.path.toWorld(bar.s, bar.d, barPs.ledgeY + 1.0);
      if (barPos.distanceTo(origin) < 11.5) {
        this.path.breachedBarricades.add(bar.id);
        this.onBarricadeBreach?.(bar.id, tricks, ownerPlayerIdx);
        tricks.pushCallout('BARRICADE BREACHED', 350, 'bonus', true);
        this.spawnBurst(barPos, 16, 0x8b6238, 12.5);
        this.spawnBurst(barPos, 10, 0x9b8c7a, 9.5);
      }
    }

    // Queue staggered chain-reaction blasts for neighboring barrels within 14.5m!
    for (const other of this.barrels) {
      if (
        other.alive &&
        other.id !== br.id &&
        other.mesh.position.distanceTo(origin) < 14.5 &&
        !this.pendingChainBlasts.some((c) => c.barrel.id === other.id)
      ) {
        if (obstacles && !obstacles.hasLineOfSight(blastOrigin, other.target.worldPos, br.s, 0.45, 0.55)) {
          continue;
        }
        this.pendingChainBlasts.push({
          barrel: other,
          timer: 0.11 + Math.random() * 0.08,
          ownerTricks: tricksOverride,
          ownerPlayerIdx,
        });
      }
    }

    // Splash-eliminate nearby bandits and targets within 13.5m that aren't shielded behind solid rock walls
    for (const bandit of this.bandits) {
      if (bandit.alive && bandit.group.position.distanceTo(origin) < 13.5) {
        if (obstacles && !obstacles.hasLineOfSight(blastOrigin, bandit.bodyTarget.worldPos, br.s, 0.45, 0.45)) {
          continue;
        }
        this.killBandit(bandit, false, false, bandit.bodyTarget.worldPos, tricks);
      }
    }
    // Also splash-eliminate external enemies (Outlaw Riders!) within 13.5m
    const hitExternalIds = new Set<number>();
    for (const [extTarget, onHit] of [...this.externalTargets.entries()]) {
      if (
        extTarget.active &&
        extTarget.kind === 'bandit_body' &&
        !hitExternalIds.has(extTarget.id) &&
        extTarget.worldPos.distanceTo(origin) < 13.5
      ) {
        if (obstacles && !obstacles.hasLineOfSight(blastOrigin, extTarget.worldPos, br.s, 0.45, 0.5)) {
          continue;
        }
        hitExternalIds.add(extTarget.id);
        // Lethal splash hit: full damage like a headshot, but it is not one for scoring or goals
        onHit(false, false, true);
      }
    }
    for (const b of this.bullseyes) {
      if (b.alive && b.group.position.distanceTo(origin) < 13.5) {
        if (obstacles && !obstacles.hasLineOfSight(blastOrigin, b.target.worldPos, br.s, 0.45, 0.55)) {
          continue;
        }
        b.alive = false;
        b.target.active = false;
        b.group.visible = false;
        this.targetsHit++;
        tricks.pushCallout('BLAST TARGET', 150, 'target', true);
      }
    }
  }

  private killBandit(
    bandit: BanditEntity,
    headshot: boolean,
    isAirborne: boolean,
    hitPos: THREE.Vector3,
    tricksOverride?: TrickSystem
  ): void {
    const tricks = tricksOverride ?? this.tricks;
    bandit.alive = false;
    bandit.dying = true;
    bandit.headTarget.active = false;
    bandit.bodyTarget.active = false;
    bandit.aimLine.visible = false;

    this.banditsEliminated++;
    tricks.bumpMultiplier(1);

    let pts = headshot ? 300 : 175;
    let label = headshot ? 'HEADSHOT' : 'OUTLAW DOWN';
    if (isAirborne) {
      pts += 150;
      label = headshot ? 'AIRBORNE HEADSHOT' : 'AIRBORNE OUTLAW';
    }
    tricks.pushCallout(label, pts, 'kill', true);

    // Launch bandit backward & slightly outward (local RNG preserves path determinism)
    bandit.deathVel.set(
      this.rng.range(2.5, 6.0),
      this.rng.range(4.5, 7.5),
      this.rng.range(-4.0, 4.0)
    );
    this.spawnBurst(hitPos, 8, 0xd94b2b, 5.5);
  }

  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene): void {
    this.explosionFX.prewarm(renderer, camera, scene);
  }

  private getBurstMaterial(colorHex: number, emissive: boolean): THREE.Material {
    const key = colorHex * 2 + (emissive ? 1 : 0);
    let mat = this.burstMatCache.get(key);
    if (!mat) {
      mat = emissive
        ? new THREE.MeshBasicMaterial({ color: colorHex })
        : new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.9 });
      this.burstMatCache.set(key, mat);
    }
    return mat;
  }

  /** A live debris bit (already in `particles`) at `pos`, flying off at (vx, vy, vz). */
  private acquireBurst(
    mat: THREE.Material,
    pos: THREE.Vector3,
    scale: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    gravity: number,
    scaleRate: number
  ): void {
    let p = this.burstPool.pop();
    if (p) {
      p.mesh.material = mat;
      p.mesh.visible = true;
    } else {
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      this.group.add(mesh);
      p = { mesh, vel: new THREE.Vector3(), life: 0, maxLife: 0, gravity: 0, scaleRate: 0 };
    }
    p.mesh.position.copy(pos);
    p.mesh.scale.setScalar(scale);
    p.vel.set(vx, vy, vz);
    p.life = life;
    p.maxLife = life;
    p.gravity = gravity;
    p.scaleRate = scaleRate;
    this.particles.push(p);
  }

  spawnBurst(
    pos: THREE.Vector3,
    count: number,
    colorHex: number,
    speed: number,
    emissive = false
  ): void {
    const mat = this.getBurstMaterial(colorHex, emissive);
    for (let i = 0; i < count; i++) {
      this.acquireBurst(
        mat,
        pos,
        emissive ? 1.5 : 0.75,
        (Math.random() - 0.5) * speed * 2,
        Math.random() * speed * 1.2 + 1.5,
        (Math.random() - 0.5) * speed * 2,
        emissive ? 0.45 : 0.65,
        emissive ? 8 : 18,
        emissive ? 2.4 : -0.7
      );
    }
  }

  private emitSoftDustPuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startSize: number,
    endSize: number,
    maxLife: number,
    alpha: number,
    wet = false
  ): void {
    const p = this.dustPuffs[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST_PUFFS;
    if (!p.active) this.activeDustCount++;
    p.active = true;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.age = 0;
    p.maxLife = maxLife;
    p.startSize = startSize;
    p.endSize = endSize;
    const rawSeed = 1 + Math.random() * 99;
    p.seed = wet ? -rawSeed : rawSeed;
    p.alpha = alpha;
    p.wet = wet;
  }

  /** A blast with no barrel behind it: dynamite. */
  explodeAt(pos: THREE.Vector3, groundY: number): void {
    this.explosionFX.spawnExplosion(pos, groundY, (x, y, z, vx, vy, vz, s0, s1, ml, a) => {
      this.emitSoftDustPuff(x, y, z, vx, vy, vz, s0, s1, ml, a);
    });
  }

  /** Dust kicked up by something other than the rider. */
  puffAt(pos: THREE.Vector3, size: number): void {
    const count = Math.max(1, Math.round(3 * size));
    const scatter = () => (Math.random() - 0.5) * 2 * size;
    for (let i = 0; i < count; i++) {
      const dx = scatter();
      const dz = scatter();
      this.emitSoftDustPuff(
        pos.x + dx,
        pos.y + 0.2 + Math.random() * 0.4 * size,
        pos.z + dz,
        dx * 0.8,
        0.6 + Math.random() * size,
        dz * 0.8,
        0.5 * size,
        1.6 * size + Math.random(),
        0.8 + Math.random() * 0.6,
        0.34
      );
    }
  }

  spawnLandingDust(pos: THREE.Vector3, intensity = 1): void {
    this.landingSkidBoost = Math.max(this.landingSkidBoost, Math.min(1.0, 0.45 + intensity * 0.35));
    const wetness = (this.dustMat.uniforms.uWetness?.value as number) ?? 0;
    const isWet = wetness > 0.2;
    const count = Math.round((10 + intensity * 10) * (isWet ? 1.25 : 1.0));
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const spd = (1.6 + Math.random() * 2.8) * (0.7 + intensity * 0.45) * (isWet ? 1.25 : 1.0);
      this.emitSoftDustPuff(
        pos.x + Math.cos(ang) * 0.35,
        pos.y + 0.18 + Math.random() * 0.22,
        pos.z + Math.sin(ang) * 0.35,
        Math.cos(ang) * spd + 0.6,
        (0.55 + Math.random() * 1.1) * (isWet ? 1.35 : 1.0),
        Math.sin(ang) * spd + 0.3,
        (0.75 + Math.random() * 0.45) * (isWet ? 0.62 : 1.0),
        (2.4 + intensity * 1.1 + Math.random() * 0.8) * (isWet ? 0.68 : 1.0),
        (0.75 + Math.random() * 0.45) * (isWet ? 0.65 : 1.0),
        isWet ? 0.52 : 0.42
      );
    }
  }

  spawnObstacleImpact(pos: THREE.Vector3, normal?: THREE.Vector3): void {
    const nx = normal ? normal.x : 0;
    const ny = normal ? normal.y : 1;
    const nz = normal ? normal.z : 0;
    const sparkMat = this.getBurstMaterial(0xffe49c, true);
    const chipMat = this.getBurstMaterial(0xb68158, false);
    for (let i = 0; i < 5; i++) {
      const isSpark = i < 2;
      const spread = isSpark ? 6.2 : 4.0;
      this.acquireBurst(
        isSpark ? sparkMat : chipMat,
        pos,
        isSpark ? 0.52 : 0.44,
        nx * (2.2 + Math.random() * 3.2) + (Math.random() - 0.5) * spread,
        ny * (2.0 + Math.random() * 2.8) + Math.random() * 2.2,
        nz * (2.2 + Math.random() * 3.2) + (Math.random() - 0.5) * spread,
        isSpark ? 0.16 : 0.42,
        isSpark ? 10 : 18,
        -0.9
      );
    }
    this.emitSoftDustPuff(
      pos.x + nx * 0.14,
      pos.y + ny * 0.14,
      pos.z + nz * 0.14,
      nx * 1.1 + (Math.random() - 0.5) * 0.6,
      ny * 0.9 + 0.5,
      nz * 1.1 + (Math.random() - 0.5) * 0.6,
      0.32,
      1.15,
      0.48,
      0.46
    );
  }

  spawnSparkBurst(point: THREE.Vector3, count = 10, colorHex = 0xffc65c): void {
    this.spawnBurst(point, count, colorHex, 7.2);
  }

  update(
    dt: number,
    time: number,
    playerS: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    grounded = true,
    onWoodBridge = false,
    obstacles?: WorldObstacleIndex,
    { braking, throttle, sliding, wheelSpin = 0, surface, assist = false }: RidingState = RIDING_IDLE,
    extraRiders?: readonly ExtraRiderInfo[]
  ): EncounterUpdateResult {
    const extraCount = extraRiders ? Math.min(extraRiders.length, this.tmpExtraChests.length) : 0;
    let extraHitDamages: number[] | undefined;
    if (extraCount > 0) {
      extraHitDamages = this.updateExtraDamages;
      for (let e = 0; e < extraCount; e++) extraHitDamages[e] = 0;
    }
    // Reused every frame: callers must consume the result before the next update()
    const res = this.updateResult;
    res.playerHitDamage = 0;
    res.extraHitDamages = extraHitDamages;
    res.explosionShake = 0;
    res.targetHitCombo = false;
    res.barrelExploded = false;
    res.explosionPos = undefined;
    res.chainExplosions = undefined;
    res.enemyFired = false;
    res.bulletWhiz = false;

    const riderChest = this.tmpRiderChest.set(playerPos.x, playerPos.y + 1.15, playerPos.z);
    for (let e = 0; e < extraCount; e++) {
      const er = extraRiders![e];
      this.tmpExtraChests[e].set(er.pos.x, er.pos.y + 1.15, er.pos.z);
    }

    const isCircuit = this.path.isCircuit;

    // Distance-cull & shadow-gate explosive barrels
    for (let i = 0; i < this.barrels.length; i++) {
      const br = this.barrels[i];
      if (!br.alive) continue;
      let absDs = Math.abs(this.path.wrapDelta(br.s, playerS));
      let nearCircuit = isCircuit && br.mesh.position.distanceTo(playerPos) < 190;
      for (let e = 0; e < extraCount; e++) {
        const er = extraRiders![e];
        const dse = Math.abs(this.path.wrapDelta(br.s, er.s));
        if (dse < absDs) absDs = dse;
        if (isCircuit && !nearCircuit && br.mesh.position.distanceTo(er.pos) < 190) nearCircuit = true;
      }
      const vis = absDs < 240 || nearCircuit;
      br.mesh.visible = vis;
      const wantShadow = vis && absDs < 82;
      if (wantShadow !== br.inShadow) {
        br.inShadow = wantShadow;
        br.bodyMesh.castShadow = wantShadow;
      }
    }

    // Animate aerial hanging targets gently & gate shadow casters
    for (let i = 0; i < this.bullseyes.length; i++) {
      const b = this.bullseyes[i];
      if (!b.alive) continue;
      let absDs = Math.abs(this.path.wrapDelta(b.s, playerS));
      let nearCircuit = isCircuit && b.group.position.distanceTo(playerPos) < 180;
      for (let e = 0; e < extraCount; e++) {
        const er = extraRiders![e];
        const dse = Math.abs(this.path.wrapDelta(b.s, er.s));
        if (dse < absDs) absDs = dse;
        if (isCircuit && !nearCircuit && b.group.position.distanceTo(er.pos) < 180) nearCircuit = true;
      }
      const inRange = absDs < 220 || nearCircuit;
      b.group.visible = inRange && b.skeet?.phase !== 2;
      const wantShadow = inRange && absDs < 82;
      if (wantShadow !== b.inShadow) {
        b.inShadow = wantShadow;
        for (let j = 0; j < b.shadowCasters.length; j++) {
          b.shadowCasters[j].castShadow = wantShadow;
        }
      }
      if (b.skeet) {
        let ahead = this.path.wrapDelta(b.s, playerS);
        for (let e = 0; e < extraCount; e++) {
          const de = this.path.wrapDelta(b.s, extraRiders![e].s);
          if (de > 0 && (ahead <= 0 || de < ahead)) ahead = de;
        }
        this.stepSkeet(b, ahead, dt, time);
      }
      if (inRange && b.isAerial && b.skeet?.phase !== 1) {
        b.plate.rotation.z = Math.sin(time * 2.2 + b.swayPhase) * 0.14;
      }
    }

    // Update Bandits & Telegraphed Combat
    for (let bi = 0; bi < this.bandits.length; bi++) {
      const bandit = this.bandits[bi];
      if (bandit.dying) {
        bandit.deathVel.y -= 20 * dt;
        bandit.group.position.addScaledVector(bandit.deathVel, dt);
        bandit.group.rotation.x += 5.5 * dt;
        bandit.group.rotation.z += 3.2 * dt;
        let minY = playerPos.y;
        for (let e = 0; e < extraCount; e++) {
          const ey = extraRiders![e].pos.y;
          if (ey < minY) minY = ey;
        }
        if (bandit.group.position.y < minY - 35) {
          bandit.dying = false;
          bandit.group.visible = false;
        }
        continue;
      }

      if (!bandit.alive) continue;

      const ds1 = this.path.wrapDelta(bandit.s, playerS);
      let absDs = Math.abs(ds1);
      let bestInWin = ds1 >= -10 && ds1 <= 110;
      let targetChest = riderChest;
      let targetVel = playerVel;
      let targetAssist = assist;
      let ds = ds1;
      let nearCircuit = isCircuit && bandit.group.position.distanceTo(playerPos) < 180;

      for (let e = 0; e < extraCount; e++) {
        const er = extraRiders![e];
        const dse = this.path.wrapDelta(bandit.s, er.s);
        const absDse = Math.abs(dse);
        if (absDse < absDs) absDs = absDse;
        if (isCircuit && !nearCircuit && bandit.group.position.distanceTo(er.pos) < 180) nearCircuit = true;
        if (er.active && dse >= -10 && dse <= 110) {
          if (!bestInWin || absDse < Math.abs(ds)) {
            bestInWin = true;
            targetChest = this.tmpExtraChests[e];
            targetVel = er.vel;
            targetAssist = er.assist === true;
            ds = dse;
          }
        }
      }

      const wantShadow = absDs < 82;
      if (wantShadow !== bandit.inShadow) {
        bandit.inShadow = wantShadow;
        for (let j = 0; j < bandit.shadowCasters.length; j++) {
          bandit.shadowCasters[j].castShadow = wantShadow;
        }
      }

      if (!bestInWin) {
        bandit.aimLine.visible = false;
        bandit.aimTimer = Math.max(0, bandit.aimTimer - dt * 1.6);
        bandit.group.visible = absDs < 220 || nearCircuit;
        continue;
      }
      bandit.group.visible = true;

      // Turn smoothly toward incoming rider + pitch rifle arms cleanly along elevation!
      const toPlayer = this.tmpToPlayer.subVectors(targetChest, bandit.group.position);
      const dist = toPlayer.length();
      const horizDist = Math.hypot(toPlayer.x, toPlayer.z) || 0.001;
      bandit.group.rotation.y = Math.atan2(-toPlayer.x, -toPlayer.z);

      bandit.recoil = Math.max(0, bandit.recoil - dt * 7.5);
      if (bandit.muzzleFlashTimer > 0) {
        bandit.muzzleFlashTimer -= dt;
        bandit.muzzleFlash.visible = bandit.muzzleFlashTimer > 0;
        bandit.muzzleFlash.rotation.z += dt * 28;
      }

      const aimPitch = THREE.MathUtils.clamp(Math.atan2(toPlayer.y - 1.34, horizDist), -0.55, 0.55);
      const breath = Math.sin(time * 2.6 + bandit.idlePhase) * 0.025;
      bandit.armsPivot.rotation.x = aimPitch + breath + bandit.recoil * 0.24;
      bandit.muzzleAnchor.updateWorldMatrix(true, false);
      bandit.muzzleAnchor.getWorldPosition(bandit.gunMuzzle);

      const vc = BANDIT_VARIANTS[bandit.variant];
      if (dist < vc.range && ds > 4) {
        // Bandits must have genuine unobstructed line-of-sight (no aiming or firing through cliffs, boulders, or bridges!)
        const hasLOS =
          !obstacles || obstacles.hasLineOfSight(bandit.gunMuzzle, targetChest, bandit.s, 0.25, 0.45);
        if (!hasLOS) {
          bandit.aimLine.visible = false;
          bandit.aimTimer = Math.max(0, bandit.aimTimer - dt * 1.6);
        } else if (bandit.cooldown > 0) {
          bandit.cooldown -= dt;
          bandit.aimLine.visible = false;
        } else {
          bandit.aimTimer += dt;
          bandit.aimLine.visible = true;

          // Update visible amber/crimson telegraph sightline via pooled materials (zero per-frame Color mutation!)
          const posAttr = bandit.aimLine.geometry.getAttribute('position') as THREE.BufferAttribute;
          posAttr.setXYZ(0, bandit.gunMuzzle.x, bandit.gunMuzzle.y, bandit.gunMuzzle.z);
          posAttr.setXYZ(1, targetChest.x, targetChest.y, targetChest.z);
          posAttr.needsUpdate = true;
          bandit.aimLine.material =
            bandit.aimTimer > vc.redAfter ? this.aimLineRedMat : this.aimLineAmberMat;

          // Fire dodgeable tracer round after 0.92s telegraph
          if (bandit.aimTimer >= vc.telegraph) {
            bandit.aimTimer = 0;
            bandit.cooldown = vc.cooldown;
            bandit.aimLine.visible = false;
            bandit.recoil = 1.0;
            bandit.muzzleFlashTimer = 0.075;
            bandit.muzzleFlash.visible = true;

            if (vc.fuse > 0) {
              bandit.muzzleFlash.visible = false;
              this.lobDynamite(bandit.gunMuzzle, targetChest, targetVel, targetAssist, vc);
            } else {
              this.fireAtRider(bandit.gunMuzzle, targetChest, targetVel, bandit.s, targetAssist, vc);
              res.enemyFired = true;
            }
          }
        }
      } else {
        // Leaving range drops the telegraph too, so re-entry always gets the full dodge window.
        bandit.aimLine.visible = false;
        bandit.aimTimer = Math.max(0, bandit.aimTimer - dt * 1.6);
      }
    }

    // Lobbed dynamite: arcs in, fizzes, then blasts whoever is within reach
    for (let i = this.sticks.length - 1; i >= 0; i--) {
      const st = this.sticks[i];
      st.age += dt;
      const t = Math.min(1, st.age / st.flight);
      st.mesh.position.lerpVectors(st.from, st.to, t);
      st.mesh.position.y += Math.sin(t * Math.PI) * st.arc;
      st.target.worldPos.copy(st.mesh.position);
      st.mesh.rotation.y = st.age * 11 * (1 - t * 0.9);
      st.spark.scale.setScalar(0.7 + 0.9 * Math.abs(Math.sin(st.age * 38)));
      if (st.age < st.fuse) continue;
      this.explodeAt(st.to, st.to.y - 0.12);
      res.barrelExploded = true;
      res.explosionShake = Math.max(res.explosionShake, 0.6);
      res.explosionPos = st.to;
      // Riders on Auto Steering were aimed beside, so a blast never catches them
      if (!assist) res.playerHitDamage += this.lobBlastDamage(st, riderChest);
      for (let e = 0; e < extraCount; e++) {
        const er = extraRiders![e];
        if (er.active && !er.assist && extraHitDamages) extraHitDamages[e] += this.lobBlastDamage(st, this.tmpExtraChests[e]);
      }
      this.retireStick(i);
    }

    // Update Enemy Projectiles (swept obstacle + rider checks using pre-allocated scratch vectors!)
    const prevPos = this.tmpPrevPos;
    const stepDir = this.tmpStepDir;
    const toRider = this.tmpToRider;
    const closestPt = this.tmpClosestPt;
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      eb.life -= dt;
      prevPos.copy(eb.pos);
      eb.pos.addScaledVector(eb.vel, dt);
      const stepDist = prevPos.distanceTo(eb.pos);
      // Track approximate bullet arc-length s toward closest player so obstacle raycasts never skip chunks
      let dbs = this.path.wrapDelta(playerS, eb.s);
      for (let e = 0; e < extraCount; e++) {
        const dbse = this.path.wrapDelta(extraRiders![e].s, eb.s);
        if (Math.abs(dbse) < Math.abs(dbs)) dbs = dbse;
      }
      eb.s = this.path.advanceS(eb.s, Math.sign(dbs) * Math.min(Math.abs(dbs), stepDist));

      let blockedByObstacle = false;
      let hitRiderIdx = -1; // 0 = P1, 1..3 = extraRiders[0..2]
      if (stepDist > 1e-4) {
        stepDir.subVectors(eb.pos, prevPos).multiplyScalar(1 / stepDist);
        toRider.subVectors(riderChest, prevPos);
        const proj1 = THREE.MathUtils.clamp(toRider.dot(stepDir), 0, stepDist);
        closestPt.copy(prevPos).addScaledVector(stepDir, proj1);
        let minRiderDist = closestPt.distanceTo(riderChest);
        let hitProj = proj1;
        let closestRiderIdx = 0;

        for (let e = 0; e < extraCount; e++) {
          if (!extraRiders![e].active) continue;
          const ec = this.tmpExtraChests[e];
          toRider.subVectors(ec, prevPos);
          const pe = THREE.MathUtils.clamp(toRider.dot(stepDir), 0, stepDist);
          closestPt.copy(prevPos).addScaledVector(stepDir, pe);
          const distE = closestPt.distanceTo(ec);
          if (distE < minRiderDist) {
            minRiderDist = distE;
            hitProj = pe;
            closestRiderIdx = e + 1;
          }
        }

        const obsHit = obstacles
          ? obstacles.castRay(prevPos, stepDir, stepDist + 0.08, eb.s, 0.01)
          : null;

        if (obsHit && (minRiderDist >= 1.15 || obsHit.distance < hitProj)) {
          blockedByObstacle = true;
          this.spawnObstacleImpact(obsHit.point, obsHit.normal);
        } else if (minRiderDist < 1.15) {
          hitRiderIdx = closestRiderIdx;
        } else if (!eb.whizzed && minRiderDist < 4.5 && hitProj > 0 && hitProj < stepDist) {
          eb.whizzed = true;
          res.bulletWhiz = true;
        }
      } else if (eb.pos.distanceTo(riderChest) < 1.15) {
        hitRiderIdx = 0;
      } else {
        for (let e = 0; e < extraCount; e++) {
          if (extraRiders![e].active && eb.pos.distanceTo(this.tmpExtraChests[e]) < 1.15) {
            hitRiderIdx = e + 1;
            break;
          }
        }
      }

      if (blockedByObstacle) {
        this.retireBullet(i);
        continue;
      }

      if (hitRiderIdx === 0) {
        res.playerHitDamage += eb.damage;
        this.retireBullet(i);
        continue;
      }
      if (hitRiderIdx > 0 && extraHitDamages) {
        extraHitDamages[hitRiderIdx - 1] += eb.damage;
        this.retireBullet(i);
        continue;
      }

      eb.mesh.position.copy(eb.pos);

      if (eb.life <= 0) {
        this.retireBullet(i);
      }
    }

    // Continuous desert tire-roost dust plume OR Monsoon glistening water-spray rooster-tail + Persistent Tire Tracks!
    const speed = playerVel.length();
    const wetness = (this.dustMat.uniforms.uWetness?.value as number) ?? 0;
    const isWetSpray = wetness > 0.2 || surface === 'water';
    this.landingSkidBoost = Math.max(0, this.landingSkidBoost - dt * 2.4);

    if (grounded && !onWoodBridge && speed > 1.8) {
      const rearX = playerPos.x - (playerVel.x / Math.max(0.1, speed)) * 0.62;
      const rearZ = playerPos.z - (playerVel.z / Math.max(0.1, speed)) * 0.62;
      const rearY = playerPos.y + 0.036;
      const stepDist = this.trackWasGrounded
        ? Math.hypot(rearX - this.lastTrackPos.x, rearZ - this.lastTrackPos.z)
        : 999;

      if (!this.trackWasGrounded || stepDist >= 0.42) {
        const prevCursor = this.trackCursor;
        this.trackCursor = (this.trackCursor + 1) % MAX_TRACK_NODES;
        if (this.trackWasGrounded && stepDist < 6.0) {
          this.trackCumDist += stepDist;
        }
        const fwdX = playerVel.x / Math.max(0.1, speed);
        const fwdZ = playerVel.z / Math.max(0.1, speed);
        const rightX = -fwdZ;
        const rightZ = fwdX;
        const skid = Math.max(braking ? 0.52 : 0, sliding * 0.92, wheelSpin * 0.72) + this.landingSkidBoost;
        const halfW = 0.095 + skid * 0.045;

        const vBase = this.trackCursor * 2;
        this.trackPosArr[vBase * 3] = rearX - rightX * halfW;
        this.trackPosArr[vBase * 3 + 1] = rearY;
        this.trackPosArr[vBase * 3 + 2] = rearZ - rightZ * halfW;
        this.trackPosArr[(vBase + 1) * 3] = rearX + rightX * halfW;
        this.trackPosArr[(vBase + 1) * 3 + 1] = rearY;
        this.trackPosArr[(vBase + 1) * 3 + 2] = rearZ + rightZ * halfW;

        const intensity = 0.58 + skid * 0.68;
        for (let side = 0; side < 2; side++) {
          const m3 = (vBase + side) * 3;
          this.trackMetaArr[m3] = this.trackCumDist;
          this.trackMetaArr[m3 + 1] = Math.max(0.001, time);
          this.trackMetaArr[m3 + 2] = intensity;
        }

        // Connect previous grounded node -> current node, and break ring-buffer wraparound seam ahead!
        const breakBase = this.trackCursor * 6;
        for (let k = 0; k < 6; k++) this.trackIdxArr[breakBase + k] = 0;

        if (this.trackWasGrounded && prevCursor >= 0 && stepDist < 6.0) {
          const segBase = prevCursor * 6;
          const i0 = prevCursor * 2;
          const i1 = this.trackCursor * 2;
          this.trackIdxArr[segBase] = i0;
          this.trackIdxArr[segBase + 1] = i0 + 1;
          this.trackIdxArr[segBase + 2] = i1;
          this.trackIdxArr[segBase + 3] = i0 + 1;
          this.trackIdxArr[segBase + 4] = i1 + 1;
          this.trackIdxArr[segBase + 5] = i1;
        }

        this.lastTrackPos.set(rearX, rearY, rearZ);
        this.trackWasGrounded = true;
        (this.tireTrackGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        (this.tireTrackGeo.getAttribute('aTrackMeta') as THREE.BufferAttribute).needsUpdate = true;
        this.tireTrackGeo.index!.needsUpdate = true;
      }
    } else {
      this.trackWasGrounded = false;
    }

    const digging =
      grounded && !onWoodBridge
        ? Math.max(THREE.MathUtils.clamp((speed - 5) / 20, 0, 1), wheelSpin * 0.95, sliding * 0.65)
        : 0;
    this.tmpRearTyre.copy(playerPos);
    const velLen = Math.max(0.1, speed);
    this.tmpRearTyre.x -= (playerVel.x / velLen) * 0.78;
    this.tmpRearTyre.z -= (playerVel.z / velLen) * 0.78;
    const loose = SURFACE_DUST[surface];
    const spin = Math.max(throttle ? 0.82 : braking ? 0.85 : 0.2, sliding * 1.55, wheelSpin * 1.85);
    this.roost.update(dt, time, Math.min(1.85, digging * spin * loose), this.tmpRearTyre, playerVel);

    if (grounded && (speed > 7.5 || wheelSpin > 0.22)) {
      const bridgeScale = onWoodBridge ? (isWetSpray ? 0.65 : 0.46) : 1.0;
      const brakeRoost = Math.max(braking ? 1.45 : 1.0, 1 + sliding * 1.25 + wheelSpin * 0.85) * loose;
      const wetRateBoost = isWetSpray ? 1.45 : 1.0;
      const effSpeed = Math.max(speed, wheelSpin * 22);
      const rate =
        THREE.MathUtils.clamp((effSpeed - 7.0) * (isWetSpray ? 1.55 : 3.6), 6, isWetSpray ? 45 : 95) * bridgeScale * brakeRoost * wetRateBoost;
      this.tireDustAccum += dt * rate;
      const fwdX = playerVel.x / Math.max(0.1, speed);
      const fwdZ = playerVel.z / Math.max(0.1, speed);
      while (this.tireDustAccum >= 1.0) {
        this.tireDustAccum -= 1.0;
        const speedNorm = Math.min(1, speed / 30);
        if (isWetSpray) {
          // Monsoon high-arcing glistening water rooster-tail spray behind rear knobby tire!
          this.emitSoftDustPuff(
            playerPos.x - fwdX * 0.88 + (Math.random() - 0.5) * 0.16,
            playerPos.y + 0.36 + Math.random() * 0.18,
            playerPos.z - fwdZ * 0.88 + (Math.random() - 0.5) * 0.16,
            -fwdX * (2.2 + speedNorm * 2.6) + (Math.random() - 0.5) * 0.75,
            1.65 + speedNorm * 1.95 + Math.random() * 0.85,
            -fwdZ * (2.2 + speedNorm * 2.6) + (Math.random() - 0.5) * 0.75,
            0.16 + speedNorm * 0.12,
            0.52 + speedNorm * 0.36,
            0.34 + Math.random() * 0.20,
            0.22 + speedNorm * 0.16,
            true
          );
        } else {
          this.emitSoftDustPuff(
            playerPos.x - fwdX * 0.95 + (Math.random() - 0.5) * 0.24,
            playerPos.y + (onWoodBridge ? 0.26 : 0.52) + Math.random() * 0.16,
            playerPos.z - fwdZ * 0.95 + (Math.random() - 0.5) * 0.24,
            -fwdX * (1.0 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85 + 0.45,
            (onWoodBridge ? 0.45 : 0.75) + Math.random() * 0.75,
            -fwdZ * (1.0 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85 + 0.25,
            (0.26 + speedNorm * 0.16) * (onWoodBridge ? 0.78 : 1.0),
            (1.5 + speedNorm * 1.3 + Math.random() * 0.7) * (onWoodBridge ? 0.5 : 1.0),
            (1.5 + Math.random() * 1.6) * (onWoodBridge ? 0.4 : 1.0),
            (0.24 + speedNorm * 0.2) * (onWoodBridge ? 0.35 : 1.0) * (braking ? 1.3 : 1.0)
          );
        }
      }
    }

    // Emit soft desert dust / spray for extra split-screen riders (P2..P4)
    const extraDustScale = extraCount > 1 ? 0.65 : 1.0;
    for (let e = 0; e < extraCount; e++) {
      const er = extraRiders![e];
      if (!er.grounded) continue;
      const spe = er.vel.length();
      if (spe <= 7.5) continue;
      const isWetE = wetness > 0.2 || er.riding.surface === 'water';
      const looseE = SURFACE_DUST[er.riding.surface];
      const bridgeScaleE = er.onWoodBridge ? (isWetE ? 0.65 : 0.46) : 1.0;
      const brakeRoostE = Math.max(er.riding.braking ? 1.45 : 1.0, 1 + er.riding.sliding) * looseE;
      const rateE =
        THREE.MathUtils.clamp((spe - 7.0) * (isWetE ? 1.4 : 3.0), 5, isWetE ? 32 : 62) *
        bridgeScaleE *
        brakeRoostE *
        extraDustScale;
      this.extraDustAccum[e] += dt * rateE;
      const fwdXE = er.vel.x / Math.max(0.1, spe);
      const fwdZE = er.vel.z / Math.max(0.1, spe);
      while (this.extraDustAccum[e] >= 1.0) {
        this.extraDustAccum[e] -= 1.0;
        const sne = Math.min(1, spe / 30);
        this.emitSoftDustPuff(
          er.pos.x - fwdXE * 0.92 + (Math.random() - 0.5) * 0.22,
          er.pos.y + (er.onWoodBridge ? 0.26 : 0.48) + Math.random() * 0.16,
          er.pos.z - fwdZE * 0.92 + (Math.random() - 0.5) * 0.22,
          -fwdXE * (1.1 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85,
          (isWetE ? 1.65 : 0.72) + Math.random() * 0.7,
          -fwdZE * (1.1 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85,
          0.22 + sne * 0.15,
          (isWetE ? 0.56 : 1.45) + sne * 1.1,
          isWetE ? 0.36 + Math.random() * 0.18 : 1.2 + Math.random() * 1.1,
          (0.22 + sne * 0.18) * (er.riding.braking ? 1.3 : 1.0),
          isWetE
        );
      }
    }

    // Update Soft Volumetric Dust Billboards (skip loop & 4 GPU bufferSubData uploads when idle!)
    if (this.activeDustCount > 0) {
      let liveAfter = 0;
      for (let i = 0; i < MAX_DUST_PUFFS; i++) {
        const dp = this.dustPuffs[i];
        if (!dp.active) {
          this.dustAlphaArr[i] = 0;
          this.dustSizeArr[i] = 0;
          continue;
        }
        dp.age += dt;
        if (dp.age >= dp.maxLife) {
          dp.active = false;
          this.dustAlphaArr[i] = 0;
          this.dustSizeArr[i] = 0;
          continue;
        }
        liveAfter++;
        const u = dp.age / dp.maxLife;
        const drag = Math.exp(-2.2 * dt);
        dp.vx = dp.vx * drag + 0.55 * dt;
        dp.vz = dp.vz * drag + 0.25 * dt;
        dp.vy = dp.vy * drag + (dp.wet ? -6.2 : 0.15) * dt;
        dp.x += dp.vx * dt;
        dp.y += dp.vy * dt;
        dp.z += dp.vz * dt;

        this.dustPosArr[i * 3] = dp.x;
        this.dustPosArr[i * 3 + 1] = dp.y;
        this.dustPosArr[i * 3 + 2] = dp.z;
        this.dustSizeArr[i] = dp.startSize + (dp.endSize - dp.startSize) * Math.pow(u, 0.7);
        // Quick fixed-time fade-in: at speed the camera is past the puff within a few tenths
        const fadeIn = Math.min(1.0, dp.age / 0.07);
        const fadeOut = Math.pow(1.0 - u, 1.45);
        this.dustAlphaArr[i] = dp.alpha * fadeIn * fadeOut;
        this.dustSeedArr[i] = dp.seed;
      }
      this.activeDustCount = liveAfter;
      (this.dustGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aSeed') as THREE.BufferAttribute).needsUpdate = true;
    }

    // Process staggered chain-reaction barrel detonations & advance volumetric explosion FX
    for (let i = this.pendingChainBlasts.length - 1; i >= 0; i--) {
      const cb = this.pendingChainBlasts[i];
      cb.timer -= dt;
      if (cb.timer <= 0) {
        this.pendingChainBlasts.splice(i, 1);
        if (cb.barrel.alive) {
          this.detonateBarrel(cb.barrel, obstacles, true, cb.ownerTricks, cb.ownerPlayerIdx);
          res.barrelExploded = true;
          res.explosionShake = Math.max(res.explosionShake, 0.78);
          const pos = cb.barrel.mesh.position.clone();
          res.explosionPos = pos;
          if (!res.chainExplosions) res.chainExplosions = [];
          res.chainExplosions.push({ pos, ownerPlayerIdx: cb.ownerPlayerIdx });
        }
      }
    }
    this.explosionFX.update(dt);

    // Update Hard Explosion/Hit Debris Particles (return expired meshes to pool!)
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        this.burstPool.push(p);
        const last = this.particles.pop()!;
        if (i < this.particles.length) this.particles[i] = last;
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      const frac = p.life / p.maxLife;
      const sc = Math.max(0.05, p.mesh.scale.x + p.scaleRate * dt);
      p.mesh.scale.setScalar(sc * (0.4 + 0.6 * frac));
    }

    return res;
  }

  /** Telemetry only (allocates): each bandit's post and state, plus lobbed sticks in the air. */
  banditTelemetry(): { list: Array<{ s: number; branch: PathBranch; variant: BanditVariant; alive: boolean; aiming: boolean }>; sticks: number; bullets: number } {
    return {
      list: this.bandits.map((b) => ({ s: Math.round(b.s), branch: b.branch, variant: b.variant, alive: b.alive, aiming: b.aimLine.visible })),
      sticks: this.sticks.length,
      bullets: this.enemyBullets.length,
    };
  }

  /** Full damage at the stick, half at the edge of the blast, none beyond it or well above it (jumped clear). */
  private lobBlastDamage(st: LobbedStick, chest: THREE.Vector3): number {
    const dy = chest.y - 1.15 - st.to.y;
    const r = Math.hypot(chest.x - st.to.x, chest.z - st.to.z);
    if (r >= LOB_BLAST_RADIUS || dy > 2.5 || dy < -2.5) return 0;
    return Math.round(st.damage * (1 - 0.5 * (r / LOB_BLAST_RADIUS)));
  }

  dispose(): void {
    this.stickGeo.dispose();
    this.stickMat.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
    this.bullseyeGeo.dispose();
    this.bullseyeRimGeo.dispose();
    this.postGeo.dispose();
    this.barrelGeo.dispose();
    this.barrelTrimGeo.dispose();
    this.barrelCapsGeo.dispose();
    this.bulletGeo.dispose();
    this.particleGeo.dispose();
    this.bullseyeTex.dispose();
    this.bullseyeMat.dispose();
    this.bullseyeSideMat.dispose();
    this.bullseyeIronMat.dispose();
    this.barrelMat.dispose();
    this.barrelLidMat.dispose();
    this.postMat.dispose();
    this.ropeMat.dispose();
    this.bulletMat.dispose();
    this.aimLineAmberMat.dispose();
    this.aimLineRedMat.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.tireTrackGeo.dispose();
    this.tireTrackMat.dispose();
    this.explosionFX.dispose();
    this.roost.dispose();
    for (const g of this.extraGeos) g.dispose();
    for (const m of this.extraMats) m.dispose();
    for (const m of this.burstMatCache.values()) m.dispose();
    this.burstMatCache.clear();
    for (const t of this.extraTexs) {
      if (!t.userData?.sharedCached) t.dispose();
    }
  }
}
