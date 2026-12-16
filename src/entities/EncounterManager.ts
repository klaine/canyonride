import * as THREE from 'three';
import { CanyonPath, PathBranch } from '../world/CanyonPath';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { ShootableTarget, ShotHitResult } from './PistolCombat';
import { TrickSystem } from './TrickSystem';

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
  mesh: THREE.Mesh;
  target: ShootableTarget;
  alive: boolean;
}

interface BanditEntity {
  id: number;
  s: number;
  branch: PathBranch;
  group: THREE.Group;
  headTarget: ShootableTarget;
  bodyTarget: ShootableTarget;
  hp: number;
  alive: boolean;
  dying: boolean;
  deathVel: THREE.Vector3;
  aimTimer: number;
  cooldown: number;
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
}

export class EncounterManager {
  readonly group = new THREE.Group();
  readonly activeTargets: ShootableTarget[] = [];

  private readonly bullseyes: BullseyeEntity[] = [];
  private readonly barrels: BarrelEntity[] = [];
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

  // Shared Geometries & Materials
  private readonly bullseyeGeo = new THREE.CylinderGeometry(0.85, 0.85, 0.14, 18);
  private readonly bullseyeRimGeo = new THREE.TorusGeometry(0.86, 0.055, 7, 22);
  private readonly postGeo = new THREE.CylinderGeometry(0.08, 0.1, 2.8, 6);
  private readonly barrelGeo = new THREE.CylinderGeometry(0.52, 0.54, 1.38, 12);
  private readonly bulletGeo = new THREE.SphereGeometry(0.16, 6, 6);
  private readonly particleGeo = new THREE.DodecahedronGeometry(0.24, 0);

  private readonly bullseyeTex: THREE.CanvasTexture;
  private readonly bullseyeMat: THREE.MeshStandardMaterial;
  private readonly bullseyeSideMat: THREE.MeshStandardMaterial;
  private readonly bullseyeIronMat: THREE.MeshStandardMaterial;
  private readonly barrelMat: THREE.MeshStandardMaterial;
  private readonly postMat: THREE.MeshStandardMaterial;
  private readonly ropeMat: THREE.MeshStandardMaterial;
  private readonly bulletMat = new THREE.MeshBasicMaterial({ color: 0xff4c24 });

  constructor(path: CanyonPath, uniforms: CanyonShaderUniforms, tricks: TrickSystem) {
    this.path = path;
    this.tricks = tricks;

    this.bullseyeGeo.rotateX(Math.PI * 0.5);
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

    this.barrelMat = new THREE.MeshStandardMaterial({
      color: 0xc22b1d,
      emissive: 0x260602,
      roughness: 0.52,
      metalness: 0.42,
    });
    applyCanyonAerialHaze(this.barrelMat, uniforms, 'prop-barrel');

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

    this.populateWorld(uniforms);
  }

  private populateWorld(uniforms: CanyonShaderUniforms): void {
    const hatMat = new THREE.MeshStandardMaterial({ color: 0x3d281a, roughness: 0.85 });
    const coatMat = new THREE.MeshStandardMaterial({ color: 0x7d583a, roughness: 0.82 });
    const scarfMat = new THREE.MeshStandardMaterial({ color: 0xc92b1e, roughness: 0.72 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xd99e78, roughness: 0.75 });
    const gunMat = new THREE.MeshStandardMaterial({ color: 0x26292e, metalness: 0.8, roughness: 0.35 });
    [hatMat, coatMat, scarfMat, headMat, gunMat].forEach((m, i) =>
      applyCanyonAerialHaze(m, uniforms, `bandit-mat-${i}`)
    );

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

      // 3. Explosive Red Fuel Barrels
      for (let b = 0; b < enc.barrelCount; b++) {
        const sb = enc.sCenter + this.path.rng.range(-5, 9);
        const ps = this.path.samplePath(sb, enc.branch);
        if (ps.onBridge) continue;
        const d = this.path.rng.range(-ps.halfWidth * 0.65, ps.halfWidth * 0.65);
        this.spawnBarrel(sb, d, ps.ledgeY + 0.69, ps);
      }

      // 4. Armed Canyon Bandits
      for (let i = 0; i < enc.banditCount; i++) {
        const sb = enc.sCenter + (i - 0.5) * this.path.rng.range(5, 11);
        const ps = this.path.samplePath(sb, enc.branch);
        if (ps.onBridge) continue;
        const onLeftPerch = this.path.rng.chance(0.55);
        const d = onLeftPerch
          ? -ps.halfWidth + this.path.rng.range(0.45, 1.35)
          : ps.halfWidth - this.path.rng.range(0.45, 1.35);
        this.spawnBandit(sb, d, ps.ledgeY, ps, enc.branch, { hatMat, coatMat, scarfMat, headMat, gunMat });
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

    const mesh = new THREE.Mesh(this.barrelGeo, this.barrelMat);
    mesh.position.set(wx, y, wz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    const target: ShootableTarget = {
      id,
      kind: 'barrel',
      worldPos: new THREE.Vector3(wx, y, wz),
      radius: 0.85,
      active: true,
    };
    this.activeTargets.push(target);
    this.barrels.push({ id, s, mesh, target, alive: true });
  }

  private spawnBandit(
    s: number,
    d: number,
    y: number,
    ps: ReturnType<CanyonPath['samplePath']>,
    branch: PathBranch,
    mats: {
      hatMat: THREE.Material;
      coatMat: THREE.Material;
      scarfMat: THREE.Material;
      headMat: THREE.Material;
      gunMat: THREE.Material;
    }
  ): void {
    const id = this.nextId++;
    const wx = ps.trailPos.x + ps.right2D.x * d;
    const wz = ps.trailPos.z + ps.right2D.z * d;

    const g = new THREE.Group();
    g.position.set(wx, y, wz);
    // Face back up the trail toward incoming rider
    g.rotation.y = Math.atan2(ps.tangent2D.x, ps.tangent2D.z);

    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.88, 0.26), mats.hatMat);
    legs.position.y = 0.44;
    legs.castShadow = true;

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.68, 0.30), mats.coatMat);
    torso.position.y = 1.22;
    torso.castShadow = true;

    const scarf = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 0.16, 8), mats.scarfMat);
    scarf.position.y = 1.56;

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), mats.headMat);
    head.position.y = 1.76;
    head.castShadow = true;

    const hatBrim = new THREE.Mesh(new THREE.CylinderGeometry(0.40, 0.42, 0.05, 12), mats.hatMat);
    hatBrim.position.y = 1.88;
    const hatCrown = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.20, 0.20, 10), mats.hatMat);
    hatCrown.position.y = 1.98;

    const carbine = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.12, 0.95), mats.gunMat);
    carbine.position.set(0.24, 1.32, -0.35);

    g.add(legs, torso, scarf, head, hatBrim, hatCrown, carbine);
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
      worldPos: new THREE.Vector3(wx, y + 1.80, wz),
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
      headTarget,
      bodyTarget,
      hp: 1,
      alive: true,
      dying: false,
      deathVel: new THREE.Vector3(),
      aimTimer: 0,
      cooldown: this.path.rng.range(0.2, 0.7),
      aimLine,
      gunMuzzle: new THREE.Vector3(wx, y + 1.34, wz),
      hitFlashTimer: 0,
    });
  }

  handlePlayerShotHit(hit: ShotHitResult, isAirborne: boolean): EncounterUpdateResult {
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
        this.detonateBarrel(br);
        res.explosionShake = 0.65;
        res.barrelExploded = true;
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

  private detonateBarrel(br: BarrelEntity): void {
    br.alive = false;
    br.target.active = false;
    br.mesh.visible = false;

    const origin = br.mesh.position.clone();
    this.tricks.bumpMultiplier(1);
    this.tricks.pushCallout('BARREL BLAST', 300, 'bonus', true);

    // Fireball burst + shockwave particles
    this.spawnBurst(origin, 22, 0xff7722, 14.0, true);
    this.spawnBurst(origin, 12, 0xffdd77, 10.0, true);

    // Splash-eliminate nearby bandits and targets within 13m
    for (const bandit of this.bandits) {
      if (bandit.alive && bandit.group.position.distanceTo(origin) < 13.5) {
        this.killBandit(bandit, false, false, bandit.bodyTarget.worldPos);
      }
    }
    for (const b of this.bullseyes) {
      if (b.alive && b.group.position.distanceTo(origin) < 13.5) {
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

  spawnBurst(
    pos: THREE.Vector3,
    count: number,
    colorHex: number,
    speed: number,
    emissive = false
  ): void {
    for (let i = 0; i < count; i++) {
      const mat = emissive
        ? new THREE.MeshBasicMaterial({ color: colorHex })
        : new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.9 });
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

  update(
    dt: number,
    time: number,
    playerS: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    grounded = true,
    onWoodBridge = false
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

      // Turn smoothly toward incoming rider
      const toPlayer = riderChest.clone().sub(bandit.group.position);
      const dist = toPlayer.length();
      bandit.group.rotation.y = Math.atan2(-toPlayer.x, -toPlayer.z);
      bandit.gunMuzzle.copy(bandit.group.position).add(new THREE.Vector3(0, 1.32, 0));

      if (dist < 78 && ds > 4) {
        if (bandit.cooldown > 0) {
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

            const projSpeed = 54;
            const travelT = Math.min(0.65, dist / projSpeed) * 0.55;
            const aimSpot = riderChest.clone().addScaledVector(playerVel, travelT);
            // Small inaccuracy cone so skilled riding naturally dodges some shots
            aimSpot.x += (Math.random() - 0.5) * 1.4;
            aimSpot.y += (Math.random() - 0.5) * 0.6;
            const dir = aimSpot.sub(bandit.gunMuzzle).normalize();

            const bMesh = new THREE.Mesh(this.bulletGeo, this.bulletMat);
            bMesh.position.copy(bandit.gunMuzzle);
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

    // Update Enemy Projectiles
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      eb.life -= dt;
      eb.pos.addScaledVector(eb.vel, dt);
      eb.mesh.position.copy(eb.pos);

      if (eb.pos.distanceTo(riderChest) < 1.15) {
        res.playerHitDamage += 14;
        this.group.remove(eb.mesh);
        this.enemyBullets.splice(i, 1);
        continue;
      }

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

    // Update Hard Explosion/Hit Debris Particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.group.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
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
    this.bulletGeo.dispose();
    this.particleGeo.dispose();
    this.bullseyeTex.dispose();
    this.bullseyeMat.dispose();
    this.bullseyeSideMat.dispose();
    this.bullseyeIronMat.dispose();
    this.barrelMat.dispose();
    this.postMat.dispose();
    this.ropeMat.dispose();
    this.bulletMat.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
  }
}
