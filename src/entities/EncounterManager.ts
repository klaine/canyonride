import * as THREE from 'three';
import { CanyonPath, PathBranch } from '../world/CanyonPath';
import type { WorldObstacleIndex } from '../world/WorldObstacles';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import {
  createBrushedSteelPBR,
  createExplosiveBarrelPBR,
  createFabricWeavePBR,
  createLeatherPBR,
  createWalnutGripPBR,
} from './EntityMaterials';
import { ShootableTarget, ShotHitResult } from './PistolCombat';
import { TrickSystem } from './TrickSystem';
import { BarrelExplosionFX } from './BarrelExplosionFX';

interface BullseyeEntity {
  id: number;
  s: number;
  group: THREE.Group;
  plate: THREE.Mesh;
  target: ShootableTarget;
  alive: boolean;
  isAerial: boolean;
  swayPhase: number;
}

interface BarrelEntity {
  id: number;
  s: number;
  groundY: number;
  mesh: THREE.Object3D;
  target: ShootableTarget;
  alive: boolean;
}

interface PendingChainBlast {
  barrel: BarrelEntity;
  timer: number;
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
  hitFlashTimer: number;
}

interface EnemyBullet {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  mesh: THREE.Mesh;
  life: number;
}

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
}

const MAX_DUST_PUFFS = 240;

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
  gl_PointSize = clamp(aSize * (420.0 / max(1.0, -mvPosition.z)), 1.0, 180.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SOFT_DUST_FRAG = /* glsl */ `
uniform vec3 uSunDir;
varying float vAlpha;
varying float vSeed;
varying vec3 vWorldPos;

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

  // Billowing organic cloud edge via 2-octave value noise
  vec2 np = uv * 2.1 + vec2(vSeed * 13.7, vSeed * 7.3);
  float wisp = dNoise(np) * 0.65 + dNoise(np * 2.3) * 0.35;
  float radial = pow(max(0.0, 1.0 - r * r), 1.65);
  float density = radial * smoothstep(0.18, 0.72, wisp + (1.0 - r) * 0.45);
  float alpha = density * vAlpha;
  if (alpha <= 0.004) discard;

  // Forward-scattered golden-ochre sunlit rim when looking toward sun
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float sunScatter = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 3.0);
  float puffShade = 0.72 + 0.28 * (-uv.y * 0.5 + 0.5) + (wisp - 0.5) * 0.16;
  vec3 baseDust = vec3(0.62, 0.41, 0.24) * puffShade;
  vec3 litDust = baseDust + vec3(0.32, 0.22, 0.12) * sunScatter;

  gl_FragColor = vec4(litDust, alpha);
}
`;

export interface EncounterUpdateResult {
  playerHitDamage: number;
  explosionShake: number;
  targetHitCombo: boolean;
  barrelExploded: boolean;
  explosionPos?: THREE.Vector3;
}

export class EncounterManager {
  readonly group = new THREE.Group();
  readonly activeTargets: ShootableTarget[] = [];

  private readonly bullseyes: BullseyeEntity[] = [];
  private readonly barrels: BarrelEntity[] = [];
  private readonly pendingChainBlasts: PendingChainBlast[] = [];
  private readonly explosionFX = new BarrelExplosionFX();
  private readonly bandits: BanditEntity[] = [];
  private readonly enemyBullets: EnemyBullet[] = [];
  private readonly particles: ParticleBurst[] = [];

  // Soft billowing desert dust particle system (THREE.Points — automatically ignored by GTAO G-buffer)
  private readonly dustPuffs: SoftDustPuff[] = [];
  private dustCursor = 0;
  private tireDustAccum = 0;
  private readonly dustGeo: THREE.BufferGeometry;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly dustPosArr = new Float32Array(MAX_DUST_PUFFS * 3);
  private readonly dustSizeArr = new Float32Array(MAX_DUST_PUFFS);
  private readonly dustAlphaArr = new Float32Array(MAX_DUST_PUFFS);
  private readonly dustSeedArr = new Float32Array(MAX_DUST_PUFFS);

  banditsEliminated = 0;
  targetsHit = 0;
  totalTargetsAndBandits = 0;

  private nextId = 1;
  private readonly path: CanyonPath;
  private readonly tricks: TrickSystem;
  private readonly enemiesEnabled: boolean;

  // Shared Geometries, Materials & Textures (pooled for crisp performance & clean disposal)
  private readonly extraGeos: THREE.BufferGeometry[] = [];
  private readonly extraMats: THREE.Material[] = [];
  private readonly extraTexs: THREE.Texture[] = [];
  private readonly burstMatCache = new Map<string, THREE.Material>();

  private readonly bullseyeGeo = new THREE.CylinderGeometry(0.85, 0.85, 0.14, 20);
  private readonly bullseyeRimGeo = new THREE.TorusGeometry(0.86, 0.055, 8, 24);
  private readonly postGeo = new THREE.CylinderGeometry(0.08, 0.1, 2.8, 7);
  private readonly barrelGeo = new THREE.CylinderGeometry(0.49, 0.51, 1.36, 18);
  private readonly barrelRibGeo = new THREE.TorusGeometry(0.505, 0.026, 7, 20);
  private readonly barrelLidGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.04, 16);
  private readonly barrelCapGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.05, 8);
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

  constructor(
    path: CanyonPath,
    uniforms: CanyonShaderUniforms,
    tricks: TrickSystem,
    enemiesEnabled = true
  ) {
    this.path = path;
    this.tricks = tricks;
    this.enemiesEnabled = enemiesEnabled;

    this.bullseyeGeo.rotateX(Math.PI * 0.5);
    this.barrelRibGeo.rotateX(Math.PI * 0.5);
    this.bulletGeo.rotateX(Math.PI * 0.5);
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
      metalness: 0.76,
    });
    applyCanyonAerialHaze(this.bullseyeIronMat, uniforms, 'target-iron');

    const barrelPbr = createExplosiveBarrelPBR();
    this.extraTexs.push(barrelPbr.map, barrelPbr.bumpMap);
    this.barrelMat = new THREE.MeshStandardMaterial({
      map: barrelPbr.map,
      bumpMap: barrelPbr.bumpMap,
      bumpScale: 0.024,
      color: 0xffffff,
      emissive: 0x1e0502,
      roughness: 0.54,
      metalness: 0.46,
    });
    applyCanyonAerialHaze(this.barrelMat, uniforms, 'prop-barrel-v2');

    this.barrelLidMat = new THREE.MeshStandardMaterial({
      color: 0x3b2c25,
      roughness: 0.62,
      metalness: 0.68,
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
      });
    }
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(this.dustPosArr, 3));
    this.dustGeo.setAttribute('aSize', new THREE.BufferAttribute(this.dustSizeArr, 1));
    this.dustGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.dustAlphaArr, 1));
    this.dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(this.dustSeedArr, 1));
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: SOFT_DUST_VERT,
      fragmentShader: SOFT_DUST_FRAG,
      uniforms: { uSunDir: uniforms.uSunDir },
      transparent: true,
      depthWrite: false,
    });
    const dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    dustPoints.frustumCulled = false;
    dustPoints.renderOrder = 4;
    this.group.add(dustPoints);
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
      this.extraTexs.push(p.map, p.bumpMap);
    });

    const coatMats = [coatRustPbr, coatSlatePbr, coatTanPbr].map((pbr, idx) => {
      const m = addMat(
        new THREE.MeshStandardMaterial({
          map: pbr.map,
          bumpMap: pbr.bumpMap,
          bumpScale: 0.018,
          roughness: 0.88,
          metalness: 0.02,
        })
      );
      applyCanyonAerialHaze(m, uniforms, `bandit-coat-${idx}`);
      return m;
    });
    const scarfHexes = [0xb8281c, 0xc77d24, 0x8f2222];
    const scarfMats = scarfHexes.map((hex, idx) => {
      const m = addMat(
        new THREE.MeshStandardMaterial({
          bumpMap: coatRustPbr.bumpMap,
          bumpScale: 0.012,
          color: hex,
          roughness: 0.82,
        })
      );
      applyCanyonAerialHaze(m, uniforms, `bandit-scarf-${idx}`);
      return m;
    });

    const hatMat = addMat(
      new THREE.MeshStandardMaterial({
        map: leatherPbr.map,
        bumpMap: leatherPbr.bumpMap,
        bumpScale: 0.016,
        color: 0x422a1c,
        roughness: 0.82,
        metalness: 0.04,
      })
    );
    const leatherDarkMat = addMat(
      new THREE.MeshStandardMaterial({
        bumpMap: leatherPbr.bumpMap,
        bumpScale: 0.015,
        color: 0x261912,
        roughness: 0.72,
        metalness: 0.08,
      })
    );
    const pantsMat = addMat(
      new THREE.MeshStandardMaterial({
        map: denimPbr.map,
        bumpMap: denimPbr.bumpMap,
        bumpScale: 0.016,
        roughness: 0.90,
        metalness: 0.02,
      })
    );
    const skinMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xd49670, roughness: 0.74, metalness: 0.02 })
    );
    const gunSteelMat = addMat(
      new THREE.MeshStandardMaterial({
        map: steelPbr.map,
        bumpMap: steelPbr.bumpMap,
        bumpScale: 0.010,
        roughness: 0.26,
        metalness: 0.90,
      })
    );
    const gunBrassMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xd9a642, roughness: 0.26, metalness: 0.92 })
    );
    const gunWalnutMat = addMat(
      new THREE.MeshStandardMaterial({
        map: walnutPbr.map,
        bumpMap: walnutPbr.bumpMap,
        bumpScale: 0.018,
        roughness: 0.62,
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

    // Pooled Bandit & Lever-Action Winchester Carbine geometries
    const banditGeos = {
      thigh: addGeo(new THREE.CapsuleGeometry(0.082, 0.30, 5, 10)),
      shin: addGeo(new THREE.CapsuleGeometry(0.072, 0.30, 5, 10)),
      boot: addGeo(new THREE.CapsuleGeometry(0.056, 0.14, 4, 8)),
      pelvis: addGeo(new THREE.CapsuleGeometry(0.135, 0.16, 5, 10)),
      torso: addGeo(new THREE.CapsuleGeometry(0.185, 0.34, 6, 12)),
      coatSkirt: addGeo(new THREE.CylinderGeometry(0.22, 0.31, 0.56, 12, 1, true, -Math.PI * 0.72, Math.PI * 1.44)),
      shoulder: addGeo(new THREE.SphereGeometry(0.095, 8, 8)),
      bandolier: addGeo(new THREE.TorusGeometry(0.24, 0.024, 6, 16)),
      cartridge: addGeo(new THREE.CylinderGeometry(0.011, 0.011, 0.052, 6)),
      buckle: addGeo(new THREE.BoxGeometry(0.09, 0.06, 0.032)),
      scarfMask: addGeo(new THREE.CylinderGeometry(0.145, 0.175, 0.14, 10)),
      head: addGeo(new THREE.SphereGeometry(0.162, 12, 10)),
      hatBrim: addGeo(this.createCurledHatBrimGeometry()),
      hatCrown: addGeo(new THREE.CylinderGeometry(0.155, 0.188, 0.21, 12)),
      hatBand: addGeo(new THREE.TorusGeometry(0.186, 0.016, 6, 16)),
      armUpper: addGeo(new THREE.CapsuleGeometry(0.058, 0.22, 5, 8)),
      armFore: addGeo(new THREE.CapsuleGeometry(0.050, 0.22, 5, 8)),
      hand: addGeo(new THREE.SphereGeometry(0.048, 8, 8)),
      // Winchester Lever-Action Carbine parts
      stock: addGeo(new THREE.BoxGeometry(0.056, 0.115, 0.34)),
      receiver: addGeo(new THREE.BoxGeometry(0.052, 0.088, 0.20)),
      barrel: addGeo(new THREE.CylinderGeometry(0.017, 0.019, 0.64, 8)),
      magTube: addGeo(new THREE.CylinderGeometry(0.013, 0.013, 0.56, 7)),
      forend: addGeo(new THREE.CapsuleGeometry(0.028, 0.22, 4, 8)),
      leverLoop: addGeo(new THREE.TorusGeometry(0.034, 0.008, 6, 10)),
      sight: addGeo(new THREE.BoxGeometry(0.010, 0.024, 0.020)),
      flash: addGeo(new THREE.OctahedronGeometry(0.18, 0)),
    };
    banditGeos.pelvis.rotateZ(Math.PI * 0.5);
    banditGeos.boot.rotateX(Math.PI * 0.5);
    banditGeos.hatBand.rotateX(Math.PI * 0.5);
    banditGeos.barrel.rotateX(Math.PI * 0.5);
    banditGeos.magTube.rotateX(Math.PI * 0.5);
    banditGeos.forend.rotateX(Math.PI * 0.5);
    banditGeos.leverLoop.rotateY(Math.PI * 0.5);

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

    let banditIdx = 0;
    for (const enc of this.path.encounters) {
      // 1. Aerial Hanging Target for mid-jump / mid-drop / bridge shooting
      if (enc.hasAerialTarget) {
        const sTarget = enc.sCenter - this.path.rng.range(2, 8);
        const ps = this.path.samplePath(sTarget, enc.branch);
        const sideD = ps.onBridge
          ? this.path.rng.range(-0.9, 0.9)
          : this.path.rng.chance(0.5)
            ? -ps.halfWidth * 0.72
            : ps.halfWidth * 0.88;
        const heightOffset = ps.onBridge ? this.path.rng.range(3.2, 4.8) : this.path.rng.range(4.2, 6.8);
        this.spawnBullseye(sTarget, sideD, ps.ledgeY + heightOffset, true, ps);
      }

      // 2. Roadside Bullseye Targets
      for (let t = 0; t < enc.targetCount; t++) {
        const st = enc.sCenter + this.path.rng.range(-10, 14);
        const ps = this.path.samplePath(st, enc.branch);
        if (ps.onBridge) continue;
        const side = t % 2 === 0 ? -1 : 1;
        const d = side * (ps.halfWidth * this.path.rng.range(0.68, 0.90));
        this.spawnBullseye(st, d, ps.ledgeY + 1.9, false, ps);
      }

      // 3. Explosive Corrugated Steel Fuel Drums
      for (let b = 0; b < enc.barrelCount; b++) {
        const sb = enc.sCenter + this.path.rng.range(-5, 9);
        const ps = this.path.samplePath(sb, enc.branch);
        if (ps.onBridge) continue;
        const d = this.path.rng.range(-ps.halfWidth * 0.65, ps.halfWidth * 0.65);
        this.spawnBarrel(sb, d, ps.ledgeY + 0.68, ps);
      }

      // 4. Armed Canyon Bandits (respects user's Enemies ON/OFF customization toggle!)
      if (this.enemiesEnabled) {
        for (let i = 0; i < enc.banditCount; i++) {
          const sb = enc.sCenter + (i - 0.5) * this.path.rng.range(5, 11);
          const ps = this.path.samplePath(sb, enc.branch);
          if (ps.onBridge) continue;
          const onLeftPerch = this.path.rng.chance(0.55);
          const d = onLeftPerch
            ? -ps.halfWidth + this.path.rng.range(0.45, 1.35)
            : ps.halfWidth - this.path.rng.range(0.45, 1.35);
          this.spawnBandit(sb, d, ps.ledgeY, ps, enc.branch, banditIdx++, banditPalette, banditGeos);
        }
      }
    }

    this.totalTargetsAndBandits = this.bullseyes.length + this.bandits.length;
  }

  private spawnBullseye(
    s: number,
    d: number,
    y: number,
    isAerial: boolean,
    ps: ReturnType<CanyonPath['samplePath']>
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
      // Physically anchor bridge aerial bullseye with timber stanchions bolted right down into the bridge deck
      // + gently sagging hemp cross-span line so it feels built into the bridge rather than floating!
      const railSpan = ps.onBridge.deckHalfWidth + 0.14;
      const uNorm = THREE.MathUtils.clamp((s - ps.onBridge.sStart) / Math.max(1, ps.onBridge.sEnd - ps.onBridge.sStart), 0, 1);
      const cableHAtS = ps.ledgeY + 1.35 + (5.6 - 1.35) * Math.pow(2 * uNorm - 1, 2);
      const topAnchorY = Math.max(y + 1.12, cableHAtS);
      const relAnchorY = topAnchorY - y;
      const deckRelY = ps.ledgeY - 0.18 - y;

      // Twin weathered timber stanchions + rustic top crossbar & diagonal corner knee braces
      const leftX = -railSpan - d;
      const rightX = railSpan - d;
      const spanW = rightX - leftX;
      const midX = (leftX + rightX) * 0.5;
      for (const side of [-1, 1]) {
        const localX = side * railSpan - d;
        const postH = Math.max(1.2, relAnchorY - deckRelY);
        const stMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.074, postH, 7), this.postMat);
        stMesh.position.set(localX, deckRelY + postH * 0.5, 0);
        stMesh.castShadow = true;
        stMesh.receiveShadow = true;
        g.add(stMesh);

        // Diagonal 45-deg frontier timber knee brace tying post cleanly up into the overhead crossbeam
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.085, 0.085), this.postMat);
        brace.position.set(localX - side * 0.24, relAnchorY - 0.24, 0);
        brace.rotation.z = -side * Math.PI * 0.25;
        brace.castShadow = true;
        g.add(brace);

        // Iron lashing bracket where stanchion meets handrail
        const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.13, 0.16), this.bullseyeIronMat);
        clamp.position.set(localX, ps.ledgeY + 1.05 - y, 0);
        g.add(clamp);
      }

      // Weathered timber overhead beam tying the gantry together + short rope sling to target ring
      const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(spanW + 0.45, 0.11, 0.11), this.postMat);
      crossBeam.position.set(midX, relAnchorY, 0);
      crossBeam.castShadow = true;
      g.add(crossBeam);

      const slingLen = Math.max(0.20, relAnchorY - 0.88);
      const sling = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, slingLen, 5), this.ropeMat);
      sling.position.set(0, 0.88 + slingLen * 0.5, 0);
      g.add(sling);

      const hook = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.14, 6), this.bullseyeIronMat);
      hook.position.set(0, 0.90, 0);
      g.add(hook);
    } else {
      // Trailside aerial target: rustic wooden timber gallows pole anchored to the trail shoulder + crossbeam + rope
      const poleSide = d >= 0 ? 1 : -1;
      const poleOffX = poleSide * 2.1;
      const heightAboveGround = Math.max(2.6, y - ps.ledgeY);
      const mastH = heightAboveGround + 1.65;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.12, mastH, 6), this.postMat);
      mast.position.set(poleOffX, 1.45 - mastH * 0.5, 0);
      mast.castShadow = true;

      const jib = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(poleOffX) + 0.55, 0.14, 0.14), this.postMat);
      jib.position.set(poleOffX * 0.5, 1.35, 0);
      jib.castShadow = true;

      const hangRope = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.55, 5), this.ropeMat);
      hangRope.position.set(0, 1.08, 0);

      g.add(mast, jib, hangRope);
    }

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
      target,
      alive: true,
      isAerial,
      swayPhase: this.path.rng.range(0, Math.PI * 2),
    });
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
    drumGroup.add(body);

    // 4 raised rolled steel reinforcement hoops (top rim, 2 rolling ribs, bottom rim)
    for (const ry of [-0.64, -0.22, 0.22, 0.65]) {
      const rib = new THREE.Mesh(this.barrelRibGeo, this.barrelLidMat);
      rib.position.y = ry;
      drumGroup.add(rib);
    }

    // Recessed dark metal top lid + twin steel bung caps
    const lid = new THREE.Mesh(this.barrelLidGeo, this.barrelLidMat);
    lid.position.y = 0.67;
    const capBig = new THREE.Mesh(this.barrelCapGeo, this.bullseyeIronMat);
    capBig.position.set(0.20, 0.70, 0.08);
    const capSmall = new THREE.Mesh(this.barrelCapGeo, this.bullseyeIronMat);
    capSmall.scale.set(0.65, 0.9, 0.65);
    capSmall.position.set(-0.22, 0.70, -0.06);
    drumGroup.add(lid, capBig, capSmall);

    this.group.add(drumGroup);

    const target: ShootableTarget = {
      id,
      kind: 'barrel',
      worldPos: new THREE.Vector3(wx, y, wz),
      radius: 0.88,
      active: true,
    };
    this.activeTargets.push(target);
    this.barrels.push({ id, s, groundY: y - 0.68, mesh: drumGroup, target, alive: true });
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

    const coatMat = palette.coatMats[variantIndex % palette.coatMats.length];
    const scarfMat = palette.scarfMats[variantIndex % palette.scarfMats.length];

    const g = new THREE.Group();
    g.position.set(wx, y, wz);
    // Face back up the trail toward incoming rider (local -Z faces aim target)
    g.rotation.y = Math.atan2(ps.tangent2D.x, ps.tangent2D.z);

    // 1. Wide gunfighter stance: separate articulated thighs, shins & heeled leather cowboy boots
    for (const side of [-1, 1]) {
      const thigh = new THREE.Mesh(geos.thigh, palette.pantsMat);
      thigh.position.set(side * 0.145, 0.72, side * 0.03);
      thigh.rotation.set(side * -0.14, 0, side * 0.08);
      thigh.castShadow = true;

      const shin = new THREE.Mesh(geos.shin, palette.leatherDarkMat);
      shin.position.set(side * 0.175, 0.34, side * 0.07);
      shin.rotation.set(side * 0.06, 0, 0);
      shin.castShadow = true;

      const boot = new THREE.Mesh(geos.boot, palette.leatherDarkMat);
      boot.position.set(side * 0.18, 0.08, side * 0.07 - 0.05);
      boot.castShadow = true;
      g.add(thigh, shin, boot);
    }

    // 2. Pelvis, gunbelt + brass buckle, torso, flared western duster coat & diagonal ammo bandolier
    const pelvis = new THREE.Mesh(geos.pelvis, palette.pantsMat);
    pelvis.position.set(0, 0.94, 0);

    const torso = new THREE.Mesh(geos.torso, coatMat);
    torso.scale.set(1.16, 1.0, 0.80);
    torso.position.set(0, 1.24, 0);
    torso.castShadow = true;

    const coatSkirt = new THREE.Mesh(geos.coatSkirt, coatMat);
    coatSkirt.position.set(0, 0.82, 0.02);
    coatSkirt.castShadow = true;

    const beltBuckle = new THREE.Mesh(geos.buckle, palette.gunBrassMat);
    beltBuckle.position.set(0, 0.99, -0.17);

    // Diagonal leather bandolier studded with gleaming brass carbine cartridges
    const bandolier = new THREE.Mesh(geos.bandolier, palette.leatherDarkMat);
    bandolier.position.set(0, 1.26, 0);
    bandolier.rotation.set(0.22, 0.08, 0.78);
    bandolier.scale.set(1.06, 1.05, 0.72);
    for (let c = -2; c <= 2; c++) {
      const shell = new THREE.Mesh(geos.cartridge, palette.gunBrassMat);
      shell.position.set(c * 0.055, 1.26 + c * 0.052, -0.175);
      shell.rotation.z = -0.68;
      g.add(shell);
    }

    for (const side of [-1, 1]) {
      const sh = new THREE.Mesh(geos.shoulder, coatMat);
      sh.position.set(side * 0.24, 1.44, 0);
      sh.castShadow = true;
      g.add(sh);
    }

    // 3. Bandana face-mask, head & curved-brim Stetson cowboy hat with leather band
    const scarfMask = new THREE.Mesh(geos.scarfMask, scarfMat);
    scarfMask.position.set(0, 1.56, -0.02);

    const head = new THREE.Mesh(geos.head, palette.skinMat);
    head.position.set(0, 1.71, 0);
    head.castShadow = true;

    const hatBrim = new THREE.Mesh(geos.hatBrim, palette.hatMat);
    hatBrim.position.set(0, 1.83, -0.01);
    hatBrim.rotation.x = 0.08;
    hatBrim.castShadow = true;

    const hatCrown = new THREE.Mesh(geos.hatCrown, palette.hatMat);
    hatCrown.scale.set(0.92, 1.0, 1.08);
    hatCrown.position.set(0, 1.94, 0);
    hatCrown.castShadow = true;

    const hatBand = new THREE.Mesh(geos.hatBand, palette.leatherDarkMat);
    hatBand.position.set(0, 1.86, 0);
    hatBand.scale.set(0.94, 1.10, 1.0);

    // 4. Articulated Two-Handed Aiming Pivot + Detailed Lever-Action Winchester Carbine!
    const armsPivot = new THREE.Group();
    armsPivot.position.set(0, 1.38, -0.04);

    // Right trigger arm (shoulder -> elbow -> forearm -> trigger hand)
    const rUpper = new THREE.Mesh(geos.armUpper, coatMat);
    rUpper.position.set(0.24, -0.08, -0.08);
    rUpper.rotation.set(Math.PI * 0.5 + 0.55, 0, -0.18);
    rUpper.castShadow = true;
    const rFore = new THREE.Mesh(geos.armFore, coatMat);
    rFore.position.set(0.18, -0.14, -0.24);
    rFore.rotation.set(Math.PI * 0.5 - 0.15, 0.35, 0);
    rFore.castShadow = true;
    const rHand = new THREE.Mesh(geos.hand, palette.leatherDarkMat);
    rHand.position.set(0.14, -0.11, -0.34);

    // Left support arm reaching forward under wooden forend
    const lUpper = new THREE.Mesh(geos.armUpper, coatMat);
    lUpper.position.set(-0.22, -0.09, -0.14);
    lUpper.rotation.set(Math.PI * 0.5 + 0.32, -0.35, 0.20);
    lUpper.castShadow = true;
    const lFore = new THREE.Mesh(geos.armFore, coatMat);
    lFore.position.set(-0.04, -0.12, -0.40);
    lFore.rotation.set(Math.PI * 0.5 - 0.08, -0.58, 0);
    lFore.castShadow = true;
    const lHand = new THREE.Mesh(geos.hand, palette.leatherDarkMat);
    lHand.position.set(0.10, -0.09, -0.54);

    // Detailed Winchester 1873 Lever-Action Carbine (walnut stock + brass receiver + blued barrel + lever loop!)
    const rifleGroup = new THREE.Group();
    rifleGroup.position.set(0.14, -0.06, -0.36);

    const stock = new THREE.Mesh(geos.stock, palette.gunWalnutMat);
    stock.position.set(0, -0.02, 0.24);
    stock.rotation.x = 0.08;
    stock.castShadow = true;

    const receiver = new THREE.Mesh(geos.receiver, palette.gunBrassMat);
    receiver.position.set(0, 0.015, 0.0);
    receiver.castShadow = true;

    const leverLoop = new THREE.Mesh(geos.leverLoop, palette.gunSteelMat);
    leverLoop.position.set(0, -0.048, 0.03);

    const barrel = new THREE.Mesh(geos.barrel, palette.gunSteelMat);
    barrel.position.set(0, 0.036, -0.40);
    barrel.castShadow = true;

    const magTube = new THREE.Mesh(geos.magTube, palette.gunSteelMat);
    magTube.position.set(0, 0.008, -0.36);

    const forend = new THREE.Mesh(geos.forend, palette.gunWalnutMat);
    forend.position.set(0, 0.010, -0.24);

    const frontSight = new THREE.Mesh(geos.sight, palette.gunBrassMat);
    frontSight.position.set(0, 0.062, -0.68);

    const muzzleAnchor = new THREE.Object3D();
    muzzleAnchor.position.set(0, 0.036, -0.74);

    const muzzleFlash = new THREE.Mesh(geos.flash, palette.muzzleFlashMat);
    muzzleFlash.position.copy(muzzleAnchor.position);
    muzzleFlash.visible = false;

    rifleGroup.add(stock, receiver, leverLoop, barrel, magTube, forend, frontSight, muzzleAnchor, muzzleFlash);
    armsPivot.add(rUpper, rFore, rHand, lUpper, lFore, lHand, rifleGroup);

    g.add(pelvis, torso, coatSkirt, beltBuckle, bandolier, scarfMask, head, hatBrim, hatCrown, hatBand, armsPivot);
    this.group.add(g);

    // Telegraph laser/glint sightline
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xffb84d,
      transparent: true,
      opacity: 0.72,
    });
    const aimLine = new THREE.Line(lineGeo, lineMat);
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
      hitFlashTimer: 0,
    });
  }

  handlePlayerShotHit(
    hit: ShotHitResult,
    isAirborne: boolean,
    obstacles?: WorldObstacleIndex
  ): EncounterUpdateResult {
    const res: EncounterUpdateResult = {
      playerHitDamage: 0,
      explosionShake: 0,
      targetHitCombo: false,
      barrelExploded: false,
    };

    const t = hit.hitTarget;
    if (!t.active) return res;

    if (t.kind === 'bullseye') {
      const b = this.bullseyes.find((x) => x.id === t.id);
      if (b && b.alive) {
        b.alive = false;
        b.target.active = false;
        b.group.visible = false;
        this.targetsHit++;
        this.tricks.bumpMultiplier(1);
        const pts = isAirborne ? 350 : 150;
        const label = isAirborne ? 'AIRBORNE DEADEYE' : 'BULLSEYE';
        this.tricks.pushCallout(label, pts, 'target', true);
        this.spawnBurst(hit.hitPoint, 10, 0xf2522e, 7.5);
        res.targetHitCombo = true;
      }
      return res;
    }

    if (t.kind === 'barrel') {
      const br = this.barrels.find((x) => x.id === t.id);
      if (br && br.alive) {
        this.detonateBarrel(br, obstacles);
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
        const headshot = t.kind === 'bandit_head';
        this.killBandit(bandit, headshot, isAirborne, hit.hitPoint);
        res.targetHitCombo = true;
      }
    }

    return res;
  }

  private detonateBarrel(br: BarrelEntity, obstacles?: WorldObstacleIndex, isChain = false): void {
    if (!br.alive) return;
    br.alive = false;
    br.target.active = false;
    br.mesh.visible = false;

    const origin = br.mesh.position.clone();
    const blastOrigin = new THREE.Vector3(origin.x, origin.y + 0.55, origin.z);
    this.tricks.bumpMultiplier(1);
    this.tricks.pushCallout(isChain ? 'CHAIN BLAST' : 'BARREL BLAST', isChain ? 400 : 300, 'bonus', true);

    // Multi-stage volumetric FBM fireball, HDR core flash, dual 3D shockwave dome + ground ring, embers & shrapnel
    this.explosionFX.spawnExplosion(origin, br.groundY, (x, y, z, vx, vy, vz, s0, s1, ml, a) => {
      this.emitSoftDustPuff(x, y, z, vx, vy, vz, s0, s1, ml, a);
    });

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
        });
      }
    }

    // Splash-eliminate nearby bandits and targets within 13.5m that aren't shielded behind solid rock walls
    for (const bandit of this.bandits) {
      if (bandit.alive && bandit.group.position.distanceTo(origin) < 13.5) {
        if (obstacles && !obstacles.hasLineOfSight(blastOrigin, bandit.bodyTarget.worldPos, br.s, 0.45, 0.45)) {
          continue;
        }
        this.killBandit(bandit, false, false, bandit.bodyTarget.worldPos);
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
        this.tricks.pushCallout('BLAST TARGET', 150, 'target', true);
      }
    }
  }

  private killBandit(
    bandit: BanditEntity,
    headshot: boolean,
    isAirborne: boolean,
    hitPos: THREE.Vector3
  ): void {
    bandit.alive = false;
    bandit.dying = true;
    bandit.headTarget.active = false;
    bandit.bodyTarget.active = false;
    bandit.aimLine.visible = false;

    this.banditsEliminated++;
    this.tricks.bumpMultiplier(1);

    let pts = headshot ? 300 : 175;
    let label = headshot ? 'HEADSHOT' : 'OUTLAW DOWN';
    if (isAirborne) {
      pts += 150;
      label = headshot ? 'AIRBORNE HEADSHOT' : 'AIRBORNE OUTLAW';
    }
    this.tricks.pushCallout(label, pts, 'kill', true);

    // Launch bandit backward & slightly outward
    bandit.deathVel.set(
      this.path.rng.range(2.5, 6.0),
      this.path.rng.range(4.5, 7.5),
      this.path.rng.range(-4.0, 4.0)
    );
    this.spawnBurst(hitPos, 8, 0xd94b2b, 5.5);
  }

  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene): void {
    this.explosionFX.prewarm(renderer, camera, scene);
  }

  private getBurstMaterial(colorHex: number, emissive: boolean): THREE.Material {
    const key = `${emissive ? 'b' : 's'}_${colorHex}`;
    let mat = this.burstMatCache.get(key);
    if (!mat) {
      mat = emissive
        ? new THREE.MeshBasicMaterial({ color: colorHex })
        : new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.9 });
      this.burstMatCache.set(key, mat);
    }
    return mat;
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
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(pos);
      mesh.scale.setScalar(emissive ? 1.5 : 0.75);
      this.group.add(mesh);

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * speed * 2,
        Math.random() * speed * 1.2 + 1.5,
        (Math.random() - 0.5) * speed * 2
      );
      this.particles.push({
        mesh,
        vel,
        life: emissive ? 0.45 : 0.65,
        maxLife: emissive ? 0.45 : 0.65,
        gravity: emissive ? 8 : 18,
        scaleRate: emissive ? 2.4 : -0.7,
      });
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
    alpha: number
  ): void {
    const p = this.dustPuffs[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST_PUFFS;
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
    p.seed = Math.random() * 100;
    p.alpha = alpha;
  }

  spawnLandingDust(pos: THREE.Vector3, intensity = 1): void {
    const count = Math.round(10 + intensity * 10);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const spd = (1.6 + Math.random() * 2.8) * (0.7 + intensity * 0.45);
      this.emitSoftDustPuff(
        pos.x + Math.cos(ang) * 0.35,
        pos.y + 0.18 + Math.random() * 0.22,
        pos.z + Math.sin(ang) * 0.35,
        Math.cos(ang) * spd + 0.6,
        0.55 + Math.random() * 1.1,
        Math.sin(ang) * spd + 0.3,
        0.75 + Math.random() * 0.45,
        2.4 + intensity * 1.1 + Math.random() * 0.8,
        0.75 + Math.random() * 0.45,
        0.42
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
      const mesh = new THREE.Mesh(this.particleGeo, isSpark ? sparkMat : chipMat);
      mesh.position.copy(pos);
      mesh.scale.setScalar(isSpark ? 0.52 : 0.44);
      this.group.add(mesh);

      const spread = isSpark ? 6.2 : 4.0;
      const vel = new THREE.Vector3(
        nx * (2.2 + Math.random() * 3.2) + (Math.random() - 0.5) * spread,
        ny * (2.0 + Math.random() * 2.8) + Math.random() * 2.2,
        nz * (2.2 + Math.random() * 3.2) + (Math.random() - 0.5) * spread
      );
      this.particles.push({
        mesh,
        vel,
        life: isSpark ? 0.16 : 0.42,
        maxLife: isSpark ? 0.16 : 0.42,
        gravity: isSpark ? 10 : 18,
        scaleRate: -0.9,
      });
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

  update(
    dt: number,
    time: number,
    playerS: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    grounded = true,
    onWoodBridge = false,
    obstacles?: WorldObstacleIndex
  ): EncounterUpdateResult {
    const res: EncounterUpdateResult = {
      playerHitDamage: 0,
      explosionShake: 0,
      targetHitCombo: false,
      barrelExploded: false,
    };

    const riderChest = playerPos.clone().add(new THREE.Vector3(0, 1.15, 0));

    // Animate aerial hanging targets gently
    for (const b of this.bullseyes) {
      if (!b.alive) continue;
      const inRange = Math.abs(b.s - playerS) < 220;
      b.group.visible = inRange;
      if (inRange && b.isAerial) {
        b.plate.rotation.z = Math.sin(time * 2.2 + b.swayPhase) * 0.14;
      }
    }

    // Update Bandits & Telegraphed Combat
    for (const bandit of this.bandits) {
      if (bandit.dying) {
        bandit.deathVel.y -= 20 * dt;
        bandit.group.position.addScaledVector(bandit.deathVel, dt);
        bandit.group.rotation.x += 5.5 * dt;
        bandit.group.rotation.z += 3.2 * dt;
        if (bandit.group.position.y < playerPos.y - 35) {
          bandit.dying = false;
          bandit.group.visible = false;
        }
        continue;
      }

      if (!bandit.alive) continue;

      const ds = bandit.s - playerS;
      if (ds < -10 || ds > 110) {
        bandit.aimLine.visible = false;
        bandit.group.visible = Math.abs(ds) < 220;
        continue;
      }
      bandit.group.visible = true;

      // Turn smoothly toward incoming rider + pitch rifle arms cleanly along elevation!
      const toPlayer = riderChest.clone().sub(bandit.group.position);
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

      if (dist < 78 && ds > 4) {
        // Bandits must have genuine unobstructed line-of-sight (no aiming or firing through cliffs, boulders, or bridges!)
        const hasLOS =
          !obstacles || obstacles.hasLineOfSight(bandit.gunMuzzle, riderChest, bandit.s, 0.25, 0.45);
        if (!hasLOS) {
          bandit.aimLine.visible = false;
          bandit.aimTimer = Math.max(0, bandit.aimTimer - dt * 1.6);
        } else if (bandit.cooldown > 0) {
          bandit.cooldown -= dt;
          bandit.aimLine.visible = false;
        } else {
          bandit.aimTimer += dt;
          bandit.aimLine.visible = true;

          // Update visible amber telegraph sightline
          const posAttr = bandit.aimLine.geometry.getAttribute('position') as THREE.BufferAttribute;
          posAttr.setXYZ(0, bandit.gunMuzzle.x, bandit.gunMuzzle.y, bandit.gunMuzzle.z);
          posAttr.setXYZ(1, riderChest.x, riderChest.y, riderChest.z);
          posAttr.needsUpdate = true;

          const lMat = bandit.aimLine.material as THREE.LineBasicMaterial;
          lMat.color.setHex(bandit.aimTimer > 0.72 ? 0xff3b1f : 0xffb84d);
          lMat.opacity = bandit.aimTimer > 0.72 ? 0.95 : 0.55;

          // Fire dodgeable tracer round after 0.92s telegraph
          if (bandit.aimTimer >= 0.92) {
            bandit.aimTimer = 0;
            bandit.cooldown = 1.65;
            bandit.aimLine.visible = false;
            bandit.recoil = 1.0;
            bandit.muzzleFlashTimer = 0.075;
            bandit.muzzleFlash.visible = true;

            const projSpeed = 54;
            const travelT = Math.min(0.65, dist / projSpeed) * 0.55;
            const aimSpot = riderChest.clone().addScaledVector(playerVel, travelT);
            // Small inaccuracy cone so skilled riding naturally dodges some shots
            aimSpot.x += (Math.random() - 0.5) * 1.4;
            aimSpot.y += (Math.random() - 0.5) * 0.6;
            const dir = aimSpot.sub(bandit.gunMuzzle).normalize();

            const bMesh = new THREE.Mesh(this.bulletGeo, this.bulletMat);
            bMesh.position.copy(bandit.gunMuzzle);
            bMesh.lookAt(bandit.gunMuzzle.clone().add(dir));
            this.group.add(bMesh);
            this.enemyBullets.push({
              pos: bandit.gunMuzzle.clone(),
              vel: dir.multiplyScalar(projSpeed),
              mesh: bMesh,
              life: 2.2,
            });
          }
        }
      } else {
        bandit.aimLine.visible = false;
      }
    }

    // Update Enemy Projectiles (swept obstacle + rider checks so enemy rounds stop on rocks, cliffs & bridges!)
    const prevPos = new THREE.Vector3();
    const stepDir = new THREE.Vector3();
    const toRider = new THREE.Vector3();
    const closestPt = new THREE.Vector3();
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      eb.life -= dt;
      prevPos.copy(eb.pos);
      eb.pos.addScaledVector(eb.vel, dt);
      const stepDist = prevPos.distanceTo(eb.pos);

      let blockedByObstacle = false;
      let hitPlayer = false;
      if (stepDist > 1e-4) {
        stepDir.subVectors(eb.pos, prevPos).multiplyScalar(1 / stepDist);
        toRider.subVectors(riderChest, prevPos);
        const proj = THREE.MathUtils.clamp(toRider.dot(stepDir), 0, stepDist);
        closestPt.copy(prevPos).addScaledVector(stepDir, proj);
        const distToRider = closestPt.distanceTo(riderChest);
        const obsHit = obstacles
          ? obstacles.castRay(prevPos, stepDir, stepDist + 0.08, playerS, 0.01)
          : null;

        if (obsHit && (distToRider >= 1.15 || obsHit.distance < proj)) {
          blockedByObstacle = true;
          this.spawnObstacleImpact(obsHit.point, obsHit.normal);
        } else if (distToRider < 1.15) {
          hitPlayer = true;
        }
      } else if (eb.pos.distanceTo(riderChest) < 1.15) {
        hitPlayer = true;
      }

      if (blockedByObstacle) {
        this.group.remove(eb.mesh);
        this.enemyBullets.splice(i, 1);
        continue;
      }

      if (hitPlayer) {
        res.playerHitDamage += 14;
        this.group.remove(eb.mesh);
        this.enemyBullets.splice(i, 1);
        continue;
      }

      eb.mesh.position.copy(eb.pos);

      if (eb.life <= 0) {
        this.group.remove(eb.mesh);
        this.enemyBullets.splice(i, 1);
      }
    }

    // Continuous soft desert tire-roost dust plume behind rear wheel (lighter fine plank-dust on wooden bridges!)
    const speed = playerVel.length();
    if (grounded && speed > 8.5) {
      const bridgeScale = onWoodBridge ? 0.46 : 1.0;
      const rate = THREE.MathUtils.clamp((speed - 8.0) * 1.5, 4, 34) * bridgeScale;
      this.tireDustAccum += dt * rate;
      const fwdX = playerVel.x / Math.max(0.1, speed);
      const fwdZ = playerVel.z / Math.max(0.1, speed);
      while (this.tireDustAccum >= 1.0) {
        this.tireDustAccum -= 1.0;
        const speedNorm = Math.min(1, speed / 30);
        this.emitSoftDustPuff(
          playerPos.x - fwdX * 0.95 + (Math.random() - 0.5) * 0.24,
          playerPos.y + (onWoodBridge ? 0.26 : 0.52) + Math.random() * 0.16,
          playerPos.z - fwdZ * 0.95 + (Math.random() - 0.5) * 0.24,
          -fwdX * (1.0 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85 + 0.45,
          (onWoodBridge ? 0.45 : 0.75) + Math.random() * 0.75,
          -fwdZ * (1.0 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.85 + 0.25,
          (0.22 + speedNorm * 0.14) * (onWoodBridge ? 0.78 : 1.0),
          (0.76 + speedNorm * 0.46) * (onWoodBridge ? 0.75 : 1.0),
          (0.45 + Math.random() * 0.26) * (onWoodBridge ? 0.85 : 1.0),
          (0.11 + speedNorm * 0.10) * (onWoodBridge ? 0.62 : 1.0)
        );
      }
    }

    // Update Soft Volumetric Dust Billboards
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
      const u = dp.age / dp.maxLife;
      // Gentle air drag + desert breeze drift
      const drag = Math.exp(-2.2 * dt);
      dp.vx = dp.vx * drag + 0.55 * dt;
      dp.vz = dp.vz * drag + 0.25 * dt;
      dp.vy = dp.vy * drag + 0.15 * dt;
      dp.x += dp.vx * dt;
      dp.y += dp.vy * dt;
      dp.z += dp.vz * dt;

      this.dustPosArr[i * 3] = dp.x;
      this.dustPosArr[i * 3 + 1] = dp.y;
      this.dustPosArr[i * 3 + 2] = dp.z;
      this.dustSizeArr[i] = dp.startSize + (dp.endSize - dp.startSize) * Math.pow(u, 0.7);
      const fadeIn = Math.min(1.0, u * 6.0);
      const fadeOut = Math.pow(1.0 - u, 1.45);
      this.dustAlphaArr[i] = dp.alpha * fadeIn * fadeOut;
      this.dustSeedArr[i] = dp.seed;
    }
    (this.dustGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.getAttribute('aSeed') as THREE.BufferAttribute).needsUpdate = true;

    // Process staggered chain-reaction barrel detonations & advance volumetric explosion FX
    for (let i = this.pendingChainBlasts.length - 1; i >= 0; i--) {
      const cb = this.pendingChainBlasts[i];
      cb.timer -= dt;
      if (cb.timer <= 0) {
        this.pendingChainBlasts.splice(i, 1);
        if (cb.barrel.alive) {
          this.detonateBarrel(cb.barrel, obstacles, true);
          res.barrelExploded = true;
          res.explosionShake = Math.max(res.explosionShake, 0.78);
          res.explosionPos = cb.barrel.mesh.position.clone();
        }
      }
    }
    this.explosionFX.update(dt);

    // Update Hard Explosion/Hit Debris Particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.group.remove(p.mesh);
        this.particles.splice(i, 1);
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

  dispose(): void {
    this.bullseyeGeo.dispose();
    this.bullseyeRimGeo.dispose();
    this.postGeo.dispose();
    this.barrelGeo.dispose();
    this.barrelRibGeo.dispose();
    this.barrelLidGeo.dispose();
    this.barrelCapGeo.dispose();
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
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.explosionFX.dispose();
    for (const g of this.extraGeos) g.dispose();
    for (const m of this.extraMats) m.dispose();
    for (const m of this.burstMatCache.values()) m.dispose();
    this.burstMatCache.clear();
    for (const t of this.extraTexs) t.dispose();
  }
}
