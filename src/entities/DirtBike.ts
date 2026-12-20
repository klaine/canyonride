import * as THREE from 'three';
import { DamageSmokeFX } from './DamageSmokeFX';
import type { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import {
  applyDynamicMacroShadowProbe,
  bakeCavityOcclusionAttribute,
  createBrushedSteelPBR,
  createEntitySurfaceMaterial,
  createFabricWeavePBR,
  createKnobbyTirePBR,
  createLeatherPBR,
  createMotoGraphicsTexture,
  createNumberPlateTexture,
  createWalnutGripPBR,
  type MotoGraphicsColors,
} from './EntityMaterials';
import { applyTrailDust, bakeJoint, createHardwareMaterial, loft, panel, rod, Vec3 } from './ModelGeometry';

export type RiderStuntPose = 'none' | 'nacnac' | 'superman' | 'heelclicker';

export interface BikeLivery {
  moto: MotoGraphicsColors;
  plateNumber: string;
  plateBandColor: string;
  plasticAccentHex: number;
  helmetSwooshColor: string;
  helmetStripeHex: number;
  goggleHex: number;
  goggleEmissiveHex: number;
  scarfTintHex: number;
  scarfSheenHex: number;
}

export const P1_BIKE_LIVERY: BikeLivery = {
  moto: {
    key: 'moto-graphics',
    gradTop: '#ec6222',
    gradMid: '#d14c16',
    gradBot: '#98431f',
    pinstripe: '#e8a838',
  },
  plateNumber: '42',
  plateBandColor: '#d9531e',
  plasticAccentHex: 0xdf541c,
  helmetSwooshColor: '#c9471a',
  helmetStripeHex: 0xdc501c,
  goggleHex: 0xe89424,
  goggleEmissiveHex: 0x261201,
  scarfTintHex: 0xffffff,
  scarfSheenHex: 0xe2907a,
};

export const P2_BIKE_LIVERY: BikeLivery = {
  moto: {
    key: 'moto-graphics-p2',
    gradTop: '#29a8f2',
    gradMid: '#1574c4',
    gradBot: '#0d4a84',
    pinstripe: '#72f0ff',
  },
  plateNumber: '07',
  plateBandColor: '#1a84d6',
  plasticAccentHex: 0x1e94e8,
  helmetSwooshColor: '#1986d8',
  helmetStripeHex: 0x1e94e8,
  goggleHex: 0x4ae0ff,
  goggleEmissiveHex: 0x06202e,
  scarfTintHex: 0x62b8e8,
  scarfSheenHex: 0x82dcff,
};

export const P3_BIKE_LIVERY: BikeLivery = {
  moto: {
    key: 'moto-graphics-p3',
    gradTop: '#36c95e',
    gradMid: '#1d913e',
    gradBot: '#105926',
    pinstripe: '#9cf765',
  },
  plateNumber: '88',
  plateBandColor: '#249f46',
  plasticAccentHex: 0x2cb552,
  helmetSwooshColor: '#249f46',
  helmetStripeHex: 0x2cb552,
  goggleHex: 0x8df56b,
  goggleEmissiveHex: 0x09260f,
  scarfTintHex: 0x68d483,
  scarfSheenHex: 0x9cf78a,
};

export const P4_BIKE_LIVERY: BikeLivery = {
  moto: {
    key: 'moto-graphics-p4',
    gradTop: '#e84393',
    gradMid: '#b8216c',
    gradBot: '#6e1240',
    pinstripe: '#ff96d0',
  },
  plateNumber: '19',
  plateBandColor: '#c92a78',
  plasticAccentHex: 0xdc3688,
  helmetSwooshColor: '#c92a78',
  helmetStripeHex: 0xdc3688,
  goggleHex: 0xff7ac4,
  goggleEmissiveHex: 0x2a081b,
  scarfTintHex: 0xe672b0,
  scarfSheenHex: 0xff9cd3,
};

export const PLAYER_BIKE_LIVERIES: readonly [BikeLivery, BikeLivery, BikeLivery, BikeLivery] = [
  P1_BIKE_LIVERY,
  P2_BIKE_LIVERY,
  P3_BIKE_LIVERY,
  P4_BIKE_LIVERY,
];

function hexStr(n: number): string {
  return `#${n.toString(16).padStart(6, '0')}`;
}

function unlockLivery(
  id: string,
  plate: string,
  grad: [string, string, string],
  pinstripe: string,
  accent: number,
  goggle: number,
  goggleGlow: number,
  scarf: number,
  scarfSheen: number
): BikeLivery {
  return {
    moto: { key: `moto-graphics-${id}`, gradTop: grad[0], gradMid: grad[1], gradBot: grad[2], pinstripe },
    plateNumber: plate,
    plateBandColor: hexStr(accent),
    plasticAccentHex: accent,
    helmetSwooshColor: hexStr(accent),
    helmetStripeHex: accent,
    goggleHex: goggle,
    goggleEmissiveHex: goggleGlow,
    scarfTintHex: scarf,
    scarfSheenHex: scarfSheen,
  };
}

/** Solo-only liveries, unlocked through `Career.ts`; split-screen riders keep the fixed P1-P4 colours. */
export const UNLOCKABLE_LIVERIES: Readonly<Record<string, BikeLivery>> = {
  dune: unlockLivery('dune', '11', ['#e6c88a', '#c49a56', '#7d5c2e'], '#fff1c9', 0xc9a050, 0xf6e2a8, 0x2a2208, 0xf0dcae, 0xfff0c8),
  gilt: unlockLivery('gilt', '01', ['#f6d34a', '#cf9d12', '#7a5a08'], '#fff7b0', 0xe8b81c, 0xfff08a, 0x2a2204, 0xf8e27a, 0xfff4a8),
  nightfall: unlockLivery('nightfall', '66', ['#3c3f66', '#22254a', '#101226'], '#9aa4ff', 0x4a4fa8, 0x9aa4ff, 0x0a0c2a, 0x6a70c8, 0x9aa4ff),
  ember: unlockLivery('ember', '13', ['#d42a2a', '#8e1414', '#4a0a0a'], '#ffb06a', 0xc42222, 0xff9a4a, 0x2a0a04, 0xe05a4a, 0xff9a7a),
  aurora: unlockLivery('aurora', '77', ['#3ee0b8', '#1f8f9e', '#27407a'], '#c8ffe8', 0x2cc6a8, 0x9affe0, 0x042a22, 0x6ae0c8, 0xb0fff0),
};

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
  grad.addColorStop(0.0, 'rgba(10, 7, 5, 0.72)');
  grad.addColorStop(0.5, 'rgba(10, 7, 5, 0.36)');
  grad.addColorStop(1.0, 'rgba(10, 7, 5, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a true 3D helical coil spring geometry for the visible rear mono-shock.
 */
function createHelicalSpringGeometry(
  coilRadius: number,
  wireRadius: number,
  height: number,
  turns: number
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const steps = turns * 10;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * coilRadius, (t - 0.5) * height, Math.sin(ang) * coilRadius));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, steps, wireRadius, 6, false);
}

/** Motocross helmet shell: rounded crown, jutting chin bar, and an open eye port. Faces -Z. */
function createHelmetShellGeometry(): THREE.BufferGeometry {
  const cols = 64;
  const rows = 42;
  const positions: number[] = [];
  const uvs: number[] = [];
  const dirs: [number, number][] = [];
  for (let r = 0; r <= rows; r++) {
    const theta = 0.001 + (r / rows) * 2.58; // stops at the neck opening
    for (let c = 0; c <= cols; c++) {
      const phi = ((c % cols) / cols) * Math.PI * 2 - Math.PI;
      const dx = Math.sin(theta) * Math.sin(phi);
      const dy = Math.cos(theta);
      const front = Math.sin(theta) * Math.cos(phi);
      const chin = Math.pow(Math.max(0, front), 1.4) * Math.exp(-Math.pow((dy + 0.4) / 0.27, 2));
      // Slight brow ridge and a spoiler-like kick at the lower back
      const brow = Math.pow(Math.max(0, front), 2) * Math.exp(-Math.pow((dy - 0.52) / 0.12, 2)) * 0.05;
      const tail = Math.pow(Math.max(0, -front), 2) * Math.exp(-Math.pow((dy - 0.12) / 0.14, 2)) * 0.07;
      const swell = 1 + chin * 0.5 + brow + tail;
      positions.push(dx * 0.135 * (1 + chin * 0.08), dy * 0.152, -front * (front > 0 ? 0.156 : 0.172) * swell);
      uvs.push(1 - c / cols, 1 - theta / Math.PI);
      dirs.push([phi, dy]);
    }
  }
  const stride = cols + 1;
  const indices: number[] = [];
  const inEyePort = (i: number): boolean => {
    const [phi, dy] = dirs[i];
    return Math.pow(Math.abs(phi) / 1.12, 4) + Math.pow(Math.abs(dy - 0.15) / 0.34, 4) < 1;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * stride + c;
      if (inEyePort(a) && inEyePort(a + 1) && inEyePort(a + stride) && inEyePort(a + stride + 1)) continue;
      indices.push(a, a + 1, a + stride, a + 1, a + stride + 1, a + stride);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const normal = geo.attributes.normal;
  const n = new THREE.Vector3();
  for (let r = 0; r <= rows; r++) {
    const a = r * stride;
    const b = a + cols;
    n.set(normal.getX(a) + normal.getX(b), normal.getY(a) + normal.getY(b), normal.getZ(a) + normal.getZ(b)).normalize();
    normal.setXYZ(a, n.x, n.y, n.z);
    normal.setXYZ(b, n.x, n.y, n.z);
  }
  return geo;
}

/** Scuffed race graphics wrapped around the helmet (texture centre = face, edges = back of the head). */
function createHelmetGraphicsTexture(livery: BikeLivery): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e4ddd0';
  ctx.fillRect(0, 0, w, h);
  const swoosh = (color: string, y0: number, y1: number, thick: number) => {
    ctx.fillStyle = color;
    for (const dir of [-1, 1]) {
      const x = (t: number) => w / 2 + dir * t * (w / 2);
      ctx.beginPath();
      ctx.moveTo(x(0.12), y0);
      ctx.bezierCurveTo(x(0.4), y0 - 30, x(0.66), y1 - 40, x(1), y1);
      ctx.lineTo(x(1), y1 + thick);
      ctx.bezierCurveTo(x(0.7), y1 + thick * 0.6, x(0.45), y0 + thick * 1.5, x(0.12), y0 + thick * 0.35);
      ctx.fill();
    }
  };
  swoosh(livery.helmetSwooshColor, 70, 190, 74);
  swoosh('#22242a', 150, 268, 26);
  swoosh(livery.helmetSwooshColor, 330, 330, 34);
  ctx.fillStyle = '#22242a';
  ctx.fillRect(0, 398, w, 60);
  ctx.fillRect(w / 2 - 14, 0, 28, 170);
  ctx.font = '900 54px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e4ddd0';
  ctx.fillText(livery.plateNumber, w * 0.04, 225);
  ctx.fillText(livery.plateNumber, w * 0.96, 225);
  // Roost scuffs & chips
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rnd() < 0.6 ? `rgba(96,62,38,${0.08 + rnd() * 0.2})` : `rgba(235,228,214,${0.1 + rnd() * 0.25})`;
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 5, 1 + rnd() * 1.6);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Subdivided 3D cloth ribbon (for wind-whipped bandana tails & split trail-duster jacket coattail).
 */
function createWindClothGeometry(
  widthTop: number,
  widthBot: number,
  length: number,
  segsX: number,
  segsY: number,
  archZ = 0.02
): { geo: THREE.BufferGeometry; basePos: Float32Array } {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segsY; iy++) {
    const v = iy / segsY; // 0 = anchored top, 1 = free trailing hem
    const w = widthTop + (widthBot - widthTop) * v;
    const y = -v * length;
    for (let ix = 0; ix <= segsX; ix++) {
      const u = ix / segsX;
      const nx = (u - 0.5) * 2.0;
      const x = nx * w * 0.5;
      const z = (1.0 - nx * nx * 0.65) * archZ * Math.sin(v * Math.PI * 0.85);
      positions.push(x, y, z);
      uvs.push(u, 1.0 - v);
    }
  }
  const stride = segsX + 1;
  for (let iy = 0; iy < segsY; iy++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const basePos = new Float32Array(positions);
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(new Float32Array(positions), 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return { geo, basePos };
}

/** A second rider on the same kind of bike, sharing the player's geometry. */
export interface OutlawBike {
  root: THREE.Object3D;
  frontWheel: THREE.Object3D;
  rearWheel: THREE.Object3D;
  dispose: () => void;
}

/** Everything an outlaw wears or rides is the same gear gone black. */
const OUTLAW_TINT = new THREE.Color(0.2, 0.19, 0.21);

export class DirtBike {
  readonly root = new THREE.Group();
  readonly chassisGroup = new THREE.Group();
  readonly steeringGroup = new THREE.Group();
  readonly frontForkLower = new THREE.Group();
  readonly rearSwingarm = new THREE.Group();

  readonly frontWheel = new THREE.Group();
  readonly rearWheel = new THREE.Group();

  // Articulated Rider
  readonly riderGroup = new THREE.Group();
  readonly torsoGroup = new THREE.Group();
  readonly headGroup = new THREE.Group();
  readonly leftArmGroup = new THREE.Group();
  readonly rightArmPivot = new THREE.Group();
  readonly leftLegGroup = new THREE.Group();
  readonly rightLegGroup = new THREE.Group();

  // Anchors for camera, pistol muzzle, left handlebar grip IK, and exhaust
  readonly helmetCamAnchor = new THREE.Object3D();
  readonly pistolMuzzleAnchor = new THREE.Object3D();
  readonly exhaustAnchor = new THREE.Object3D();
  private readonly leftGripAnchor = new THREE.Object3D();
  private readonly leftUpperArm = new THREE.Group();
  private readonly leftForeArm = new THREE.Group();

  private isFirstPerson = false;
  private pistolRecoil = 0;
  private cylinderTargetAngle = 0;
  private cylinderCurAngle = 0;
  private frontWheelAngle = 0;
  private rearWheelAngle = 0;
  private frontWheelSpeed = 0;
  private rearWheelSpeed = 0;
  private nacBlend = 0;
  private superBlend = 0;
  private heelBlend = 0;
  private windClock = 0;

  // Scratch vectors/quaternions for left-arm 2-bone IK, pistol aim & helmet cam framing (zero per-frame allocations)
  private readonly tmpGripWorld = new THREE.Vector3();
  private readonly tmpGripLocal = new THREE.Vector3();
  private readonly tmpAimLocal = new THREE.Vector3();
  private readonly tmpShoulderToGrip = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpPole = new THREE.Vector3();
  private readonly tmpBend = new THREE.Vector3();
  private readonly tmpElbow = new THREE.Vector3();
  private readonly tmpForeVec = new THREE.Vector3();
  private readonly tmpAxisX = new THREE.Vector3();
  private readonly tmpAxisY = new THREE.Vector3();
  private readonly tmpAxisZ = new THREE.Vector3();
  private readonly upY = new THREE.Vector3(0, 1, 0);
  private readonly tmpBasisMat = new THREE.Matrix4();
  private readonly helmetPitchQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    -0.075
  );

  private revolverCylinder!: THREE.Group;
  private revolverHammer!: THREE.Mesh;
  private scarfTailA!: THREE.Mesh;
  private scarfTailB!: THREE.Mesh;
  private scarfGeoA!: THREE.BufferGeometry;
  private scarfGeoB!: THREE.BufferGeometry;
  private scarfBasePosA!: Float32Array;
  private scarfBasePosB!: Float32Array;
  private jacketTailL!: THREE.Mesh;
  private jacketTailR!: THREE.Mesh;
  private jacketTailGeo!: THREE.BufferGeometry;
  private jacketTailBasePos!: Float32Array;
  private contactShadow!: THREE.Mesh;
  private contactShadowMat!: THREE.MeshBasicMaterial;
  private tailLightMat!: THREE.MeshStandardMaterial;
  private smoke: DamageSmokeFX | null = null;
  private readonly tmpExhaust = new THREE.Vector3();

  /** Body parts that would block the Helmet Cam. */
  private readonly torsoBody = new THREE.Group();
  private readonly hipsGroup = new THREE.Group();
  /** Plain materials baked into the shared hardware material. */
  private readonly swatches = new Set<THREE.Material>();

  private readonly livery: BikeLivery;

  // Materials, textures & geometries for cleanup
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly textures: THREE.Texture[] = [];
  private macroLightingBound = false;

  constructor(livery: BikeLivery = P1_BIKE_LIVERY) {
    this.livery = livery;
    this.root.userData.playerMaskUuid = this.root.uuid;
    this.buildBike();
    this.buildRider();
    this.bakeModel();
  }

  /**
   * Binds the 3D altitude-aware Macro Canyon Shadow & Sky-AO probe texture across all PBR bike & rider materials.
   */
  bindMacroLighting(uniforms: CanyonShaderUniforms): void {
    if (this.macroLightingBound) return;
    this.macroLightingBound = true;
    for (let i = 0; i < this.materials.length; i++) {
      const m = this.materials[i];
      if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        applyDynamicMacroShadowProbe(m as THREE.MeshStandardMaterial, uniforms, `bike-m${i}`);
        m.needsUpdate = true;
      }
    }
  }

  private addMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private addGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private addTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private buildBike(): void {
    const motoPbr = createMotoGraphicsTexture(this.livery.moto);
    const knobby = createKnobbyTirePBR();
    const plateTex = this.addTex(
      createNumberPlateTexture(this.livery.plateNumber, this.livery.plateBandColor)
    );
    const shadowTex = this.addTex(createContactShadowTexture());
    [motoPbr, knobby].forEach((p) => {
      this.addTex(p.map);
      this.addTex(p.bumpMap);
      this.addTex(p.normalMap);
      this.addTex(p.roughnessMap);
    });

    // Satin rally motocross fairings with factory graphics + matte mud/dust splatter roughness
    const plasticOrange = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: motoPbr.map,
          normalMap: motoPbr.normalMap,
          normalScale: new THREE.Vector2(0.18, 0.18),
          roughnessMap: motoPbr.roughnessMap,
          color: 0xffffff,
          roughness: 0.92,
          metalness: 0.02,
          envMapIntensity: 0.52,
        },
        {
          clearcoat: 0.16,
          clearcoatRoughnessMap: motoPbr.roughnessMap,
          clearcoatRoughness: 0.62,
        }
      )
    );
    const plasticAccent = this.addMat(
      new THREE.MeshStandardMaterial({
        color: this.livery.plasticAccentHex,
        roughness: 0.54,
        metalness: 0.03,
        envMapIntensity: 0.50,
      })
    );
    const frameDark = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e2026,
        roughness: 0.54,
        metalness: 0.68,
        envMapIntensity: 0.48,
      })
    );
    const carbonMat = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x22252b,
        roughness: 0.50,
        metalness: 0.32,
        envMapIntensity: 0.45,
      })
    );
    const brushedAlum = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x7f8489,
        roughness: 0.46,
        metalness: 0.80,
        envMapIntensity: 0.52,
      })
    );
    const chromeMetal = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xd8dee6,
        roughness: 0.32,
        metalness: 0.86,
        envMapIntensity: 0.58,
      })
    );
    const titaniumHeat = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x86705c,
        roughness: 0.42,
        metalness: 0.78,
        envMapIntensity: 0.52,
      })
    );
    const goldAnodized = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xd8a038,
        roughness: 0.38,
        metalness: 0.78,
        envMapIntensity: 0.52,
      })
    );
    const darkRimMat = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a1c20,
        roughness: 0.46,
        metalness: 0.70,
        envMapIntensity: 0.48,
      })
    );
    const tireRubber = this.addMat(
      new THREE.MeshStandardMaterial({
        map: knobby.map,
        normalMap: knobby.normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: knobby.roughnessMap,
        roughness: 0.96,
        metalness: 0.02,
      })
    );
    const lugRubber = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b1a1c,
        roughness: 0.92,
        metalness: 0.02,
      })
    );
    const seatVinyl = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x221d1a,
        roughness: 0.80,
        metalness: 0.04,
      })
    );
    const numberPlateMat = this.addMat(
      new THREE.MeshStandardMaterial({
        map: plateTex,
        color: 0xffffff,
        roughness: 0.58,
        metalness: 0.02,
        envMapIntensity: 0.45,
      })
    );
    const creamPlastic = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xefe5d2,
        roughness: 0.56,
        metalness: 0.02,
        envMapIntensity: 0.45,
      })
    );
    const headLightMat = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xfff6e0,
        emissive: 0xffd996,
        emissiveIntensity: 1.8,
        roughness: 0.14,
        metalness: 0.1,
      })
    );
    this.tailLightMat = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xff2c14,
        emissive: 0xcc1808,
        emissiveIntensity: 1.5,
        roughness: 0.2,
      })
    );

    this.root.add(this.chassisGroup);

    // Soft grounding contact shadow right under the wheels
    this.contactShadowMat = this.addMat(
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    this.contactShadow = new THREE.Mesh(
      this.addGeo(new THREE.PlaneGeometry(1.05, 2.38)),
      this.contactShadowMat
    );
    this.contactShadow.rotation.x = -Math.PI * 0.5;
    this.contactShadow.position.set(0, 0.035, 0.05);
    this.root.add(this.contactShadow);

    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      parent.add(mesh);
      return mesh;
    };
    const occ = bakeCavityOcclusionAttribute;
    const SIDES = [-1, 1] as const;
    const chassis = this.chassisGroup;

    // --- 1. FRAME: cast twin spars, down-tubes & subframe ---
    for (const s of SIDES) {
      add(chassis, loft([
        { p: [s * 0.04, 0.905, -0.45], w: 0.016, h: 0.04 },
        { p: [s * 0.1, 0.83, -0.3], w: 0.015, h: 0.042 },
        { p: [s * 0.122, 0.67, -0.06], w: 0.016, h: 0.04 },
        { p: [s * 0.112, 0.46, 0.13], w: 0.02, h: 0.05 },
      ], { n: 3.4, segments: 14 }), brushedAlum);
      add(chassis, rod([[s * 0.03, 0.8, -0.43], [s * 0.07, 0.56, -0.34], [s * 0.085, 0.35, -0.22], [s * 0.1, 0.33, 0.0], [s * 0.105, 0.38, 0.14]], 0.017, { steps: 20 }), frameDark);
      add(chassis, rod([[s * 0.1, 0.76, 0.06], [s * 0.095, 0.82, 0.36], [s * 0.085, 0.875, 0.7]], 0.013), brushedAlum);
      add(chassis, rod([[s * 0.11, 0.52, 0.14], [s * 0.105, 0.7, 0.38], [s * 0.09, 0.85, 0.6]], 0.012), brushedAlum);
    }

    // --- 2. ENGINE, RADIATORS, SKID PLATE ---
    const crank = add(chassis, occ(new THREE.CylinderGeometry(0.13, 0.135, 0.25, 28)), brushedAlum);
    crank.rotation.z = Math.PI * 0.5;
    crank.position.set(0, 0.46, -0.03);
    for (const s of SIDES) {
      // Domed clutch & ignition covers with bolt heads
      const cover = add(chassis, occ(new THREE.SphereGeometry(0.1, 24, 14)), s > 0 ? frameDark : goldAnodized);
      cover.scale.set(0.36, 1, 1);
      cover.position.set(s * 0.125, 0.45, s > 0 ? -0.01 : -0.05);
      for (let b = 0; b < 6; b++) {
        const a = (b / 6) * Math.PI * 2;
        const bolt = add(chassis, new THREE.CylinderGeometry(0.0065, 0.0065, 0.016, 6), chromeMetal);
        bolt.rotation.z = Math.PI * 0.5;
        bolt.position.set(s * 0.142, 0.45 + Math.cos(a) * 0.082, (s > 0 ? -0.01 : -0.05) + Math.sin(a) * 0.082);
      }
    }
    const gearbox = add(chassis, occ(loft([
      { p: [0, 0.44, 0.02], w: 0.115, h: 0.085 },
      { p: [0, 0.45, 0.12], w: 0.105, h: 0.07 },
      { p: [0, 0.45, 0.18], w: 0.08, h: 0.05 },
    ], { n: 3 })), brushedAlum);
    gearbox.castShadow = true;
    const barrel = add(chassis, occ(new THREE.CylinderGeometry(0.083, 0.092, 0.24, 24)), brushedAlum);
    barrel.position.set(0, 0.63, -0.1);
    barrel.rotation.x = 0.22;
    for (let f = 0; f < 7; f++) {
      const fin = add(chassis, occ(new THREE.CylinderGeometry(0.118, 0.118, 0.008, 24), { creviceStrength: 0.48 }), brushedAlum);
      fin.position.set(0, 0.55 + f * 0.027, -0.083 - f * 0.006);
      fin.rotation.x = 0.22;
    }
    add(chassis, occ(loft([
      { p: [0, 0.765, -0.19], w: 0.07, h: 0.03 },
      { p: [0, 0.775, -0.13], w: 0.085, h: 0.042 },
      { p: [0, 0.765, -0.06], w: 0.07, h: 0.03 },
    ], { n: 3.2 })), frameDark);
    for (const s of SIDES) {
      const core = add(chassis, occ(new THREE.BoxGeometry(0.1, 0.25, 0.034)), frameDark);
      core.position.set(s * 0.11, 0.77, -0.4);
      core.rotation.x = 0.3;
      for (let lv = 0; lv < 7; lv++) {
        const slat = add(chassis, new THREE.BoxGeometry(0.104, 0.007, 0.05), brushedAlum);
        slat.position.set(s * 0.11, 0.672 + lv * 0.033, -0.376 - lv * 0.0098);
        slat.rotation.x = 0.62;
      }
      add(chassis, rod([[s * 0.09, 0.65, -0.36], [s * 0.07, 0.62, -0.25], [s * 0.05, 0.6, -0.17]], 0.012), seatVinyl);
    }
    add(chassis, panel([
      [[-0.075, 0.5, -0.31], [0, 0.49, -0.335], [0.075, 0.5, -0.31]],
      [[-0.12, 0.36, -0.26], [0, 0.335, -0.275], [0.12, 0.36, -0.26]],
      [[-0.13, 0.315, -0.08], [0, 0.29, -0.08], [0.13, 0.315, -0.08]],
      [[-0.12, 0.325, 0.12], [0, 0.305, 0.12], [0.12, 0.325, 0.12]],
    ], 0.006), brushedAlum);

    // --- 3. BODYWORK: tank, radiator shrouds, seat, side plates, rear fender ---
    add(chassis, loft([
      { p: [0, 0.91, -0.46], w: 0.05, h: 0.045, hb: 0.06 },
      { p: [0, 0.922, -0.38], w: 0.1, h: 0.066, hb: 0.1 },
      { p: [0, 0.92, -0.26], w: 0.13, h: 0.075, hb: 0.13 },
      { p: [0, 0.905, -0.12], w: 0.108, h: 0.058, hb: 0.12 },
      { p: [0, 0.885, 0.02], w: 0.08, h: 0.04, hb: 0.1 },
    ], { n: 2.5, segments: 28, steps: 26, round: 0.02 }), plasticOrange);
    const cap = add(chassis, new THREE.CylinderGeometry(0.034, 0.038, 0.022, 20), frameDark);
    cap.position.set(0, 0.998, -0.3);
    add(chassis, rod([[0, 1.008, -0.3], [0, 1.045, -0.35], [0, 1.04, -0.43], [0, 1.0, -0.47]], 0.005), seatVinyl);

    for (const s of SIDES) {
      add(chassis, panel([
        [[s * 0.125, 0.945, -0.5], [s * 0.178, 0.955, -0.39], [s * 0.16, 0.94, -0.2], [s * 0.112, 0.905, -0.02]],
        [[s * 0.168, 0.865, -0.545], [s * 0.222, 0.87, -0.4], [s * 0.192, 0.855, -0.18], [s * 0.128, 0.83, 0.02]],
        [[s * 0.172, 0.765, -0.51], [s * 0.212, 0.76, -0.37], [s * 0.18, 0.755, -0.18], [s * 0.134, 0.75, -0.02]],
        [[s * 0.148, 0.675, -0.42], [s * 0.176, 0.65, -0.32], [s * 0.158, 0.655, -0.18], [s * 0.132, 0.68, -0.07]],
      ], 0.007, { segU: 22, segV: 16, flipU: s > 0 }), plasticOrange);

      add(chassis, panel([
        [[s * 0.098, 0.862, 0.1], [s * 0.128, 0.872, 0.34], [s * 0.118, 0.888, 0.6], [s * 0.082, 0.91, 0.86]],
        [[s * 0.134, 0.78, 0.13], [s * 0.17, 0.79, 0.35], [s * 0.156, 0.815, 0.58], [s * 0.104, 0.862, 0.8]],
        [[s * 0.13, 0.69, 0.2], [s * 0.158, 0.7, 0.36], [s * 0.152, 0.735, 0.54], [s * 0.114, 0.8, 0.71]],
      ], 0.007, { segU: 20, segV: 12, flipU: s > 0 }), numberPlateMat);
    }

    add(chassis, loft([
      { p: [0, 0.918, -0.12], w: 0.045, h: 0.026, hb: 0.03 },
      { p: [0, 0.915, 0.04], w: 0.078, h: 0.036, hb: 0.05 },
      { p: [0, 0.9, 0.22], w: 0.112, h: 0.04, hb: 0.05 },
      { p: [0, 0.905, 0.44], w: 0.118, h: 0.042, hb: 0.045 },
      { p: [0, 0.925, 0.64], w: 0.09, h: 0.03, hb: 0.03 },
    ], { n: 3.6, segments: 28, steps: 30, round: 0.018, wrinkle: (v, a) => 1 + (Math.sin(a) > 0.2 ? 0.02 * Math.max(0, Math.sin(v * 70)) : 0) }), seatVinyl);

    const fenderRow = (y: number, z: number, w: number, droop: number): Vec3[] => [
      [-w, y - droop, z], [-w * 0.62, y - droop * 0.2, z], [0, y, z], [w * 0.62, y - droop * 0.2, z], [w, y - droop, z],
    ];
    add(chassis, panel([
      fenderRow(0.985, 1.16, 0.05, 0.012),
      fenderRow(0.965, 1.03, 0.085, 0.026),
      fenderRow(0.935, 0.86, 0.1, 0.04),
      fenderRow(0.905, 0.68, 0.108, 0.05),
      fenderRow(0.885, 0.5, 0.1, 0.05),
    ], 0.007, { segU: 16, segV: 20 }), plasticOrange);
    const tailLight = add(chassis, loft([
      { p: [-0.045, 0.94, 1.105], w: 0.012, h: 0.012 },
      { p: [0, 0.944, 1.115], w: 0.014, h: 0.016 },
      { p: [0.045, 0.94, 1.105], w: 0.012, h: 0.012 },
    ], { n: 3 }), this.tailLightMat);
    tailLight.castShadow = false;

    // --- 4. EXHAUST ---
    add(chassis, rod([[0.03, 0.67, -0.19], [0.1, 0.64, -0.275], [0.172, 0.55, -0.22], [0.178, 0.5, -0.04], [0.172, 0.57, 0.16], [0.18, 0.69, 0.36]], [0.023, 0.023, 0.023, 0.024, 0.026, 0.028], { steps: 40, segments: 16 }), titaniumHeat);
    add(chassis, loft([
      { p: [0.18, 0.7, 0.38], w: 0.03, h: 0.032 },
      { p: [0.184, 0.728, 0.46], w: 0.05, h: 0.06 },
      { p: [0.188, 0.778, 0.64], w: 0.052, h: 0.064 },
      { p: [0.188, 0.82, 0.8], w: 0.048, h: 0.058 },
    ], { n: 3, segments: 22, round: 0.012 }), brushedAlum);
    add(chassis, loft([
      { p: [0.188, 0.82, 0.8], w: 0.049, h: 0.059 },
      { p: [0.188, 0.836, 0.862], w: 0.036, h: 0.042 },
    ], { n: 2.8, segments: 22 }), carbonMat);
    const outlet = add(chassis, new THREE.CylinderGeometry(0.02, 0.02, 0.03, 16, 1, true), chromeMetal);
    outlet.rotation.x = Math.PI * 0.5 - 0.24;
    outlet.position.set(0.188, 0.842, 0.885);
    this.exhaustAnchor.position.set(0.188, 0.845, 0.91);
    chassis.add(this.exhaustAnchor);

    // --- 5. SHOCK & FOOT CONTROLS ---
    const shaft = add(chassis, new THREE.CylinderGeometry(0.014, 0.014, 0.4, 12), chromeMetal);
    const coil = add(chassis, createHelicalSpringGeometry(0.036, 0.0085, 0.25, 7), goldAnodized);
    for (const part of [shaft, coil]) {
      part.position.set(0, 0.61, 0.22);
      part.rotation.x = 0.44;
    }
    add(chassis, rod([[0.1, 0.6, 0.2], [0.125, 0.64, 0.24], [0.13, 0.69, 0.25]], 0.022), goldAnodized);
    for (const s of SIDES) {
      add(chassis, rod([[s * 0.1, 0.36, 0.1], [s * 0.2, 0.352, 0.1]], 0.014), frameDark);
      const peg = add(chassis, occ(new THREE.BoxGeometry(0.095, 0.014, 0.055)), brushedAlum);
      peg.position.set(s * 0.245, 0.352, 0.1);
      for (let t = 0; t < 8; t++) {
        const tooth = add(chassis, new THREE.ConeGeometry(0.006, 0.012, 4), brushedAlum);
        tooth.position.set(s * (0.206 + (t % 4) * 0.026), 0.365, t < 4 ? 0.077 : 0.123);
      }
    }
    add(chassis, rod([[0.125, 0.37, 0.04], [0.15, 0.36, -0.04], [0.155, 0.355, -0.13]], [0.01, 0.008, 0.011]), brushedAlum);
    add(chassis, rod([[-0.125, 0.42, 0.02], [-0.145, 0.42, -0.06], [-0.15, 0.415, -0.12]], [0.009, 0.007, 0.011]), brushedAlum);

    // --- 6. STEERING: forks, clamps, plate, fender, bars ---
    const steering = this.steeringGroup;
    steering.position.set(0, 0.94, -0.48);
    steering.rotation.x = 0.38;
    chassis.add(steering);
    for (const s of SIDES) {
      const upper = add(steering, new THREE.CylinderGeometry(0.0285, 0.0285, 0.56, 22), goldAnodized);
      upper.position.set(s * 0.12, -0.18, 0);
      const forkCap = add(steering, new THREE.CylinderGeometry(0.022, 0.026, 0.02, 12), frameDark);
      forkCap.position.set(s * 0.12, 0.108, 0);
      for (const y of [0.06, -0.12]) {
        const clamp = add(steering, new THREE.CylinderGeometry(0.041, 0.041, 0.036, 20), frameDark);
        clamp.position.set(s * 0.12, y, 0);
      }
      const riser = add(steering, new THREE.CylinderGeometry(0.019, 0.023, 0.05, 14), frameDark);
      riser.position.set(s * 0.05, 0.095, 0.005);
    }
    for (const y of [0.06, -0.12]) {
      add(steering, loft([
        { p: [-0.12, y, 0], w: 0.03, h: 0.016 },
        { p: [0, y, 0.016], w: 0.042, h: 0.018 },
        { p: [0.12, y, 0], w: 0.03, h: 0.016 },
      ], { n: 3.2 }), frameDark);
    }
    add(steering, panel([
      [[-0.085, 0.165, -0.085], [0, 0.18, -0.112], [0.085, 0.165, -0.085]],
      [[-0.12, 0.07, -0.088], [0, 0.07, -0.135], [0.12, 0.07, -0.088]],
      [[-0.105, -0.03, -0.092], [0, -0.035, -0.142], [0.105, -0.03, -0.092]],
      [[-0.05, -0.1, -0.1], [0, -0.11, -0.13], [0.05, -0.1, -0.1]],
    ], 0.007, { flipU: true, segV: 14 }), numberPlateMat);
    const lens = add(steering, loft([
      { p: [-0.042, -0.065, -0.128], w: 0.012, h: 0.014 },
      { p: [0, -0.07, -0.142], w: 0.014, h: 0.018 },
      { p: [0.042, -0.065, -0.128], w: 0.012, h: 0.014 },
    ], { n: 3 }), headLightMat);
    lens.castShadow = false;
    const dash = add(steering, loft([
      { p: [0, 0.135, -0.035], w: 0.045, h: 0.024 },
      { p: [0, 0.16, -0.055], w: 0.045, h: 0.024 },
    ], { n: 4, up: [0, 0.4, 1], round: 0.006 }), carbonMat);
    dash.castShadow = false;

    add(steering, panel([
      fenderRow(-0.305, -0.66, 0.035, 0.008),
      fenderRow(-0.262, -0.54, 0.078, 0.024),
      fenderRow(-0.192, -0.34, 0.1, 0.036),
      fenderRow(-0.118, -0.12, 0.1, 0.036),
      fenderRow(-0.106, 0.08, 0.078, 0.032),
      fenderRow(-0.18, 0.24, 0.055, 0.02),
    ], 0.007, { segU: 16, segV: 26 }), plasticOrange);

    add(steering, rod([
      [-0.415, 0.165, 0.02], [-0.25, 0.166, 0.02], [-0.15, 0.142, 0.006], [-0.07, 0.122, 0.002], [0.07, 0.122, 0.002], [0.15, 0.142, 0.006], [0.25, 0.166, 0.02], [0.415, 0.165, 0.02],
    ], 0.0135, { steps: 44, segments: 14 }), chromeMetal);
    add(steering, rod([[-0.17, 0.165, 0.012], [0.17, 0.165, 0.012]], 0.0085), brushedAlum);
    add(steering, loft([
      { p: [-0.105, 0.163, 0.01], w: 0.03, h: 0.028 },
      { p: [0.105, 0.163, 0.01], w: 0.03, h: 0.028 },
    ], { n: 3.4, round: 0.01 }), plasticAccent);
    for (const s of SIDES) {
      const ribs = 14;
      const profile = Array.from({ length: ribs * 2 + 1 }, (_, i) => new THREE.Vector2(0.0215 + (i % 2) * 0.0022, -0.066 + (i / (ribs * 2)) * 0.132));
      const grip = add(steering, new THREE.LatheGeometry(profile, 18), seatVinyl);
      grip.rotation.z = Math.PI * 0.5;
      grip.position.set(s * 0.34, 0.165, 0.02);
      const flange = add(steering, new THREE.TorusGeometry(0.026, 0.005, 8, 20), seatVinyl);
      flange.rotation.y = Math.PI * 0.5;
      flange.position.set(s * 0.272, 0.165, 0.02);
      const perch = add(steering, new THREE.CylinderGeometry(0.021, 0.021, 0.034, 14), frameDark);
      perch.rotation.z = Math.PI * 0.5;
      perch.position.set(s * 0.235, 0.165, 0.019);
      add(steering, rod([[s * 0.235, 0.16, -0.012], [s * 0.285, 0.157, -0.036], [s * 0.35, 0.153, -0.038], [s * 0.392, 0.152, -0.03]], [0.009, 0.0065, 0.006, 0.0085], { steps: 16 }), brushedAlum);
      // Cable or hose sweeping down to the frame
      add(steering, rod([[s * 0.225, 0.17, -0.004], [s * 0.15, 0.2, -0.07], [s * 0.07, 0.1, -0.08], [s * 0.05, -0.04, -0.05]], 0.0042, { steps: 20, segments: 7 }), seatVinyl);
      add(steering, panel([
        [[s * 0.232, 0.19, -0.058], [s * 0.32, 0.199, -0.086], [s * 0.405, 0.189, -0.062], [s * 0.43, 0.18, -0.012]],
        [[s * 0.22, 0.165, -0.066], [s * 0.32, 0.165, -0.104], [s * 0.418, 0.162, -0.074], [s * 0.445, 0.16, -0.008]],
        [[s * 0.24, 0.142, -0.058], [s * 0.32, 0.126, -0.084], [s * 0.4, 0.134, -0.06], [s * 0.427, 0.142, -0.012]],
      ], 0.006, { segU: 18, segV: 8 }), plasticAccent);
    }

    // Exact left handlebar grip target for 2-bone IK so rider's gloved left hand stays locked squarely onto the rubber grip
    this.leftGripAnchor.position.set(-0.325, 0.166, 0.02);
    steering.add(this.leftGripAnchor);

    // --- 7. FRONT FORK LOWERS + FRONT WHEEL ---
    const fork = this.frontForkLower;
    fork.position.set(0, -0.58, 0);
    steering.add(fork);
    for (const s of SIDES) {
      const stanchion = add(fork, new THREE.CylinderGeometry(0.0225, 0.0225, 0.36, 18), chromeMetal);
      stanchion.position.set(s * 0.12, 0.16, 0);
      add(fork, loft([
        { p: [s * 0.12, 0.02, 0], w: 0.026, h: 0.032 },
        { p: [s * 0.112, -0.05, 0], w: 0.02, h: 0.036 },
        { p: [s * 0.1, -0.085, 0], w: 0.014, h: 0.022 },
      ], { up: [0, 0, 1] }), frameDark);
      add(fork, panel([
        [[s * 0.098, 0.22, -0.034], [s * 0.124, 0.222, -0.043], [s * 0.15, 0.22, -0.02]],
        [[s * 0.094, 0.09, -0.038], [s * 0.126, 0.09, -0.05], [s * 0.158, 0.09, -0.018]],
        [[s * 0.1, -0.06, -0.038], [s * 0.124, -0.065, -0.046], [s * 0.148, -0.06, -0.02]],
      ], 0.005, { segU: 8 }), creamPlastic);
    }
    const frontCaliper = add(fork, occ(loft([
      { p: [-0.082, 0.07, 0.075], w: 0.018, h: 0.03 },
      { p: [-0.082, 0.015, 0.11], w: 0.018, h: 0.03 },
    ], { n: 3.4, up: [0, 1, 0.4] })), goldAnodized);
    frontCaliper.castShadow = false;

    this.buildWheel(this.frontWheel, 0.34, 0.09, false, tireRubber, lugRubber, darkRimMat, goldAnodized, chromeMetal, brushedAlum);
    this.frontWheel.position.set(0, -0.05, 0);
    fork.add(this.frontWheel);

    // --- 8. SWINGARM, CHAIN & REAR WHEEL ---
    const swing = this.rearSwingarm;
    swing.position.set(0, 0.44, 0.14);
    chassis.add(swing);
    for (const s of SIDES) {
      add(swing, loft([
        { p: [s * 0.085, 0, -0.02], w: 0.022, h: 0.045 },
        { p: [s * 0.122, -0.012, 0.16], w: 0.018, h: 0.047 },
        { p: [s * 0.132, -0.036, 0.4], w: 0.015, h: 0.036 },
        { p: [s * 0.118, -0.06, 0.63], w: 0.015, h: 0.028 },
      ], { n: 3.6, segments: 16 }), brushedAlum);
    }
    add(swing, rod([[-0.09, 0, 0.12], [0.09, 0, 0.12]], 0.03), brushedAlum);
    for (const [y0, y1] of [[0.036, 0.06], [-0.075, -0.165]]) {
      for (let l = 0; l < 22; l++) {
        const t = l / 21;
        const link = add(swing, new THREE.BoxGeometry(l % 2 ? 0.015 : 0.01, 0.015, 0.021), frameDark);
        link.position.set(-0.078, y0 + (y1 - y0) * t, -0.01 + t * 0.6);
      }
    }
    add(swing, loft([
      { p: [-0.078, -0.14, 0.42], w: 0.016, h: 0.028 },
      { p: [-0.078, -0.158, 0.5], w: 0.016, h: 0.034 },
    ], { n: 3.4 }), plasticAccent);
    add(swing, occ(loft([
      { p: [0.088, 0.045, 0.5], w: 0.018, h: 0.028 },
      { p: [0.088, 0.05, 0.57], w: 0.018, h: 0.028 },
    ], { n: 3.4 })), goldAnodized);

    this.buildWheel(this.rearWheel, 0.33, 0.125, true, tireRubber, lugRubber, darkRimMat, goldAnodized, chromeMetal, brushedAlum);
    this.rearWheel.position.set(0, -0.06, 0.6);
    swing.add(this.rearWheel);

    // Untextured looks that can share the one hardware material
    for (const m of [plasticAccent, frameDark, carbonMat, brushedAlum, chromeMetal, titaniumHeat, goldAnodized, darkRimMat, lugRubber, seatVinyl, creamPlastic]) {
      this.swatches.add(m);
    }
  }

  private buildWheel(
    target: THREE.Group,
    radius: number,
    width: number,
    isRear: boolean,
    tireMat: THREE.Material,
    lugMat: THREE.Material,
    rimMat: THREE.Material,
    hubMat: THREE.Material,
    spokeMat: THREE.Material,
    rotorMat: THREE.Material
  ): void {
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      target.add(mesh);
      return mesh;
    };
    const across = (mesh: THREE.Mesh, x = 0): void => {
      mesh.rotation.z = Math.PI * 0.5;
      mesh.position.x = x;
    };
    const rimR = radius - width * 0.86;

    const tire = add(new THREE.TorusGeometry(radius - width * 0.46, width * 0.44, 20, 56), tireMat);
    tire.rotation.y = Math.PI * 0.5;

    // Staggered knobs: paired centre blocks alternating with wide ones, and canted side-biters
    const rows = isRear ? 30 : 34;
    for (let i = 0; i < rows; i++) {
      const ang = (i / rows) * Math.PI * 2;
      const knob = (x: number, r: number, w: number, h: number, l: number, cant: number, a: number) => {
        const k = add(bakeCavityOcclusionAttribute(new THREE.BoxGeometry(w, h, l), { undersideStrength: 0.2 }), lugMat);
        k.position.set(x, Math.cos(a) * r, Math.sin(a) * r);
        k.rotation.set(a, 0, cant);
      };
      const knobLen = ((Math.PI * 2 * radius) / rows) * 0.52;
      if (i % 2) knob(0, radius - 0.008, width * 0.34, 0.026, knobLen, 0, ang);
      else for (const s of [-1, 1]) knob(s * width * 0.2, radius - 0.012, width * 0.2, 0.026, knobLen, -s * 0.2, ang);
      for (const s of [-1, 1]) knob(s * width * 0.4, radius - width * 0.17, width * 0.17, 0.028, knobLen * 0.8, -s * 0.72, ang + Math.PI / rows);
    }

    const rimHalf = width * 0.27;
    const rim = add(
      new THREE.LatheGeometry(
        [
          [rimR - 0.012, -rimHalf * 0.4], [rimR + 0.004, -rimHalf * 0.75], [rimR + 0.022, -rimHalf], [rimR + 0.026, -rimHalf * 0.86],
          [rimR + 0.006, -rimHalf * 0.4], [rimR + 0.002, 0], [rimR + 0.006, rimHalf * 0.4], [rimR + 0.026, rimHalf * 0.86],
          [rimR + 0.022, rimHalf], [rimR + 0.004, rimHalf * 0.75], [rimR - 0.012, rimHalf * 0.4], [rimR - 0.016, 0], [rimR - 0.012, -rimHalf * 0.4],
        ].map(([r, y]) => new THREE.Vector2(r, y)),
        56
      ),
      rimMat
    );
    across(rim);

    const hubHalf = width * 0.5;
    across(
      add(
        new THREE.LatheGeometry(
          [[0.0, -hubHalf], [0.03, -hubHalf], [0.048, -hubHalf * 0.8], [0.048, -hubHalf * 0.62], [0.026, -hubHalf * 0.4], [0.024, 0], [0.026, hubHalf * 0.4], [0.048, hubHalf * 0.62], [0.048, hubHalf * 0.8], [0.03, hubHalf], [0.0, hubHalf]].map(([r, y]) => new THREE.Vector2(r, y)),
          24
        ),
        hubMat
      )
    );

    // Wave brake rotor on a spider carrier
    const rotorX = (isRear ? 1 : -1) * width * 0.56;
    const rotorR = radius * (isRear ? 0.34 : 0.4);
    const disc = new THREE.Shape();
    const hole = new THREE.Path();
    for (let i = 0; i <= 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const outer = rotorR + Math.sin(a * 10) * 0.005;
      const inner = rotorR - 0.032;
      if (i === 0) {
        disc.moveTo(outer, 0);
        hole.moveTo(inner, 0);
      } else {
        disc.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
        hole.lineTo(Math.cos(a) * inner, Math.sin(a) * inner);
      }
    }
    disc.holes.push(hole);
    const rotor = add(new THREE.ExtrudeGeometry(disc, { depth: 0.004, bevelEnabled: false, curveSegments: 1 }), rotorMat);
    rotor.rotation.y = Math.PI * 0.5;
    rotor.position.x = rotorX - 0.002;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      add(
        rod([[rotorX, Math.cos(a) * 0.04, Math.sin(a) * 0.04], [rotorX, Math.cos(a + 0.35) * (rotorR - 0.026), Math.sin(a + 0.35) * (rotorR - 0.026)]], 0.005, { segments: 6, steps: 3 }),
        rimMat
      );
    }

    if (isRear) {
      const teeth = 42;
      const sprocketShape = new THREE.Shape();
      for (let i = 0; i < teeth * 2; i++) {
        const a = (i / (teeth * 2)) * Math.PI * 2;
        const r = i % 2 ? 0.112 : 0.104;
        if (i === 0) sprocketShape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else sprocketShape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      sprocketShape.closePath();
      const bore = new THREE.Path();
      bore.absarc(0, 0, 0.07, 0, Math.PI * 2, true);
      sprocketShape.holes.push(bore);
      const sprocket = add(new THREE.ExtrudeGeometry(sprocketShape, { depth: 0.005, bevelEnabled: false, curveSegments: 20 }), hubMat);
      sprocket.rotation.y = Math.PI * 0.5;
      sprocket.position.x = -0.081;
    }

    // Laced spokes, crossing from alternating hub flanges to the rim
    const spokes = 32;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      const side = i % 2 ? 1 : -1;
      const lead = (i % 4 < 2 ? 1 : -1) * 0.55;
      const inner = new THREE.Vector3(side * hubHalf * 0.7, Math.cos(a + lead) * 0.046, Math.sin(a + lead) * 0.046);
      const outer = new THREE.Vector3(side * rimHalf * 0.15, Math.cos(a) * (rimR - 0.008), Math.sin(a) * (rimR - 0.008));
      const spoke = add(new THREE.CylinderGeometry(0.0022, 0.0022, inner.distanceTo(outer), 4, 1, true), spokeMat);
      spoke.position.lerpVectors(inner, outer, 0.5);
      spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), outer.sub(inner).normalize());
    }
  }

  private buildRider(): void {
    const leatherPbr = createLeatherPBR('#683d25', '#d49442');
    const denimPbr = createFabricWeavePBR('#2a3648', 'rgba(176, 128, 86, 0.28)');
    const canvasPbr = createFabricWeavePBR('#857054', 'rgba(155, 114, 78, 0.24)');
    const scarfPbr = createFabricWeavePBR('#b82b1d', 'rgba(140, 82, 54, 0.18)');
    const bluedSteel = createBrushedSteelPBR('#2e333c');
    const walnutPbr = createWalnutGripPBR();

    [leatherPbr, denimPbr, canvasPbr, scarfPbr, bluedSteel, walnutPbr].forEach((p) => {
      this.addTex(p.map);
      this.addTex(p.bumpMap);
      this.addTex(p.normalMap);
      this.addTex(p.roughnessMap);
    });

    const jacketLeather = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: leatherPbr.map,
          normalMap: leatherPbr.normalMap,
          normalScale: new THREE.Vector2(0.70, 0.70),
          roughnessMap: leatherPbr.roughnessMap,
          color: 0xffffff,
          roughness: 0.92,
          metalness: 0.03,
          envMapIntensity: 0.42,
        },
        {
          sheen: 0.18,
          sheenRoughness: 0.86,
          sheenColor: new THREE.Color(0xc89e76),
        }
      )
    );
    const darkLeather = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x2c1e16,
        roughness: 0.86,
        metalness: 0.05,
        envMapIntensity: 0.40,
      })
    );
    const packCanvas = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: canvasPbr.map,
          normalMap: canvasPbr.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: canvasPbr.roughnessMap,
          color: 0xffffff,
          roughness: 0.96,
          metalness: 0.0,
          envMapIntensity: 0.38,
        },
        {
          sheen: 0.22,
          sheenRoughness: 0.88,
          sheenColor: new THREE.Color(0xd2b894),
        }
      )
    );
    const bedrollCanvas = this.addMat(
      createEntitySurfaceMaterial(
        {
          normalMap: canvasPbr.normalMap,
          normalScale: new THREE.Vector2(0.50, 0.50),
          color: 0x5c664a,
          roughness: 0.94,
          envMapIntensity: 0.38,
        },
        {
          sheen: 0.20,
          sheenRoughness: 0.86,
          sheenColor: new THREE.Color(0xb6bc9a),
        }
      )
    );
    const brassMetal = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4a242,
        roughness: 0.40,
        metalness: 0.82,
        envMapIntensity: 0.52,
      })
    );
    const denimPants = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: denimPbr.map,
          normalMap: denimPbr.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: denimPbr.roughnessMap,
          color: 0xffffff,
          roughness: 0.96,
          metalness: 0.01,
          envMapIntensity: 0.38,
        },
        {
          sheen: 0.22,
          sheenRoughness: 0.86,
          sheenColor: new THREE.Color(0xaea08e),
        }
      )
    );
    const armorPolymer = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x1d1f24,
        roughness: 0.56,
        metalness: 0.14,
        envMapIntensity: 0.44,
      })
    );
    const bootDark = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e1815,
        roughness: 0.82,
        metalness: 0.06,
        envMapIntensity: 0.42,
      })
    );
    const buckleAlum = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xc2c8d0,
        roughness: 0.42,
        metalness: 0.80,
        envMapIntensity: 0.52,
      })
    );
    const scarfCrimson = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: scarfPbr.map,
          normalMap: scarfPbr.normalMap,
          normalScale: new THREE.Vector2(0.45, 0.45),
          color: this.livery.scarfTintHex,
          roughness: 0.88,
          envMapIntensity: 0.40,
          side: THREE.DoubleSide,
        },
        {
          sheen: 0.26,
          sheenRoughness: 0.82,
          sheenColor: new THREE.Color(this.livery.scarfSheenHex),
        }
      )
    );
    const helmetStripe = this.addMat(
      createEntitySurfaceMaterial(
        {
          color: this.livery.helmetStripeHex,
          roughness: 0.42,
          metalness: 0.04,
          envMapIntensity: 0.52,
        },
        {
          clearcoat: 0.18,
          clearcoatRoughness: 0.38,
        }
      )
    );
    const goggleIridium = this.addMat(
      createEntitySurfaceMaterial(
        {
          color: this.livery.goggleHex,
          emissive: this.livery.goggleEmissiveHex,
          roughness: 0.24,
          metalness: 0.80,
          envMapIntensity: 0.56,
        },
        {
          clearcoat: 0.24,
          clearcoatRoughness: 0.22,
        }
      )
    );
    const gloveLeather = this.addMat(new THREE.MeshStandardMaterial({ color: 0x2a211b, roughness: 0.84, metalness: 0.02 }));
    const bootPlate = this.addMat(new THREE.MeshStandardMaterial({ color: 0xb9b0a0, roughness: 0.6, metalness: 0.02 }));
    const gunBluedSteel = this.addMat(
      new THREE.MeshStandardMaterial({
        map: bluedSteel.map,
        normalMap: bluedSteel.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: bluedSteel.roughnessMap,
        color: 0x8d8f96,
        roughness: 0.44,
        metalness: 0.84,
        envMapIntensity: 0.54,
      })
    );
    const gunWalnut = this.addMat(
      new THREE.MeshStandardMaterial({
        map: walnutPbr.map,
        normalMap: walnutPbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: walnutPbr.roughnessMap,
        color: 0xffffff,
        roughness: 0.82,
        metalness: 0.04,
      })
    );

    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      parent.add(mesh);
      return mesh;
    };
    const SIDES = [-1, 1] as const;
    const BACK: Vec3 = [0, 0, 1];
    /** Cloth bunching: rings of folds that tighten toward `at` (0..1 along the limb). */
    const folds = (at: number, depth: number, rings = 7) => (v: number, a: number) => {
      const near = Math.exp(-Math.pow((v - at) / 0.2, 2));
      return 1 + depth * (0.35 + near) * Math.sin(v * rings * 6.283 + Math.sin(a * 2 + v * 5) * 1.5) + depth * 0.5 * Math.sin(a * 3 + v * 9);
    };

    this.riderGroup.position.set(0, 0.92, 0.18);
    this.chassisGroup.add(this.riderGroup);

    // --- HIPS & GUN BELT (hidden in Helmet Cam) ---
    this.riderGroup.add(this.hipsGroup);
    add(this.hipsGroup, loft([
      { p: [0, -0.07, 0.03], w: 0.15, h: 0.115, hb: 0.1 },
      { p: [0, 0.0, 0.025], w: 0.158, h: 0.12, hb: 0.105 },
      { p: [0, 0.08, 0.0], w: 0.142, h: 0.102, hb: 0.098 },
    ], { up: BACK, n: 2.4, segments: 24, round: 0.03 }), denimPants);
    add(this.hipsGroup, loft([
      { p: [0, 0.035, 0.012], w: 0.158, h: 0.116, hb: 0.109 },
      { p: [0, 0.075, 0.002], w: 0.152, h: 0.11, hb: 0.105 },
    ], { up: BACK, n: 2.4, segments: 28, steps: 2, round: 0.002 }), darkLeather);
    const buckle = add(this.hipsGroup, new THREE.BoxGeometry(0.06, 0.04, 0.012), brassMetal);
    buckle.position.set(0, 0.055, -0.108);
    for (let c = 0; c < 9; c++) {
      const shell = add(this.hipsGroup, new THREE.CylinderGeometry(0.0055, 0.0055, 0.03, 8), brassMetal);
      const a = 0.35 + c * 0.13;
      shell.position.set(-Math.cos(a) * 0.162, 0.056, 0.006 + Math.sin(a) * 0.12);
    }
    add(this.hipsGroup, loft([
      { p: [0.17, 0.04, 0.0], w: 0.018, h: 0.04 },
      { p: [0.182, -0.04, -0.02], w: 0.02, h: 0.036 },
      { p: [0.184, -0.14, -0.055], w: 0.016, h: 0.022 },
    ], { up: BACK, n: 2.8 }), darkLeather);

    // --- TORSO: hunched leather jacket, rucksack, bedroll, scarf (hidden in Helmet Cam) ---
    this.torsoGroup.position.set(0, 0.06, -0.02);
    this.torsoGroup.rotation.x = 0.3;
    this.riderGroup.add(this.torsoGroup);
    this.torsoGroup.add(this.torsoBody);

    add(this.torsoBody, loft([
      { p: [0, 0.0, 0.0], w: 0.146, h: 0.106, hb: 0.1 },
      { p: [0, 0.1, 0.008], w: 0.15, h: 0.112, hb: 0.104 },
      { p: [0, 0.2, 0.014], w: 0.166, h: 0.122, hb: 0.112 },
      { p: [0, 0.3, 0.014], w: 0.186, h: 0.122, hb: 0.108 },
      { p: [0, 0.385, 0.006], w: 0.186, h: 0.104, hb: 0.09 },
      { p: [0, 0.44, -0.004], w: 0.126, h: 0.082, hb: 0.076 },
      { p: [0, 0.49, -0.014], w: 0.07, h: 0.066, hb: 0.06 },
    ], { up: BACK, n: 2.5, segments: 36, steps: 40, round: 0.01, wrinkle: folds(0.16, 0.012, 9) }), jacketLeather);
    // Stitched shoulder yoke
    for (const s of SIDES) {
      add(this.torsoBody, panel([
        [[s * 0.06, 0.455, 0.06], [s * 0.11, 0.452, 0.0], [s * 0.09, 0.43, -0.07]],
        [[s * 0.14, 0.43, 0.085], [s * 0.19, 0.43, 0.0], [s * 0.15, 0.405, -0.082]],
        [[s * 0.17, 0.36, 0.105], [s * 0.228, 0.37, 0.0], [s * 0.175, 0.345, -0.09]],
      ], 0.008), darkLeather);
      // Pack straps: over the shoulder, down the chest, back under the arm
      add(this.torsoBody, rod([[s * 0.085, 0.4, 0.135], [s * 0.09, 0.47, 0.05], [s * 0.095, 0.468, -0.03], [s * 0.1, 0.39, -0.108], [s * 0.105, 0.25, -0.12], [s * 0.15, 0.13, -0.06], [s * 0.135, 0.12, 0.1]], 0.011, { steps: 40, segments: 10 }), darkLeather);
      const bk = add(this.torsoBody, new THREE.BoxGeometry(0.034, 0.028, 0.01), brassMetal);
      bk.position.set(s * 0.102, 0.31, -0.13);
      bk.rotation.x = -0.1;
    }
    add(this.torsoBody, loft([
      { p: [0, 0.085, 0.155], w: 0.098, h: 0.042, hb: 0.05 },
      { p: [0, 0.16, 0.172], w: 0.122, h: 0.062, hb: 0.06 },
      { p: [0, 0.27, 0.172], w: 0.124, h: 0.06, hb: 0.06 },
      { p: [0, 0.35, 0.155], w: 0.106, h: 0.044, hb: 0.05 },
    ], { up: BACK, n: 3.4, segments: 30, steps: 26, round: 0.022, wrinkle: folds(0.5, 0.01, 4) }), packCanvas);
    add(this.torsoBody, loft([
      { p: [0, 0.1, 0.226], w: 0.07, h: 0.018 },
      { p: [0, 0.19, 0.238], w: 0.072, h: 0.018 },
    ], { up: BACK, n: 3.6, round: 0.012 }), packCanvas);
    add(this.torsoBody, panel([
      [[-0.105, 0.375, 0.125], [0, 0.39, 0.135], [0.105, 0.375, 0.125]],
      [[-0.118, 0.375, 0.195], [0, 0.39, 0.212], [0.118, 0.375, 0.195]],
      [[-0.122, 0.3, 0.236], [0, 0.3, 0.246], [0.122, 0.3, 0.236]],
      [[-0.112, 0.235, 0.24], [0, 0.215, 0.25], [0.112, 0.235, 0.24]],
    ], 0.008), darkLeather);
    for (const s of SIDES) {
      add(this.torsoBody, rod([[s * 0.06, 0.39, 0.18], [s * 0.06, 0.31, 0.25], [s * 0.06, 0.2, 0.262]], 0.0075), darkLeather);
      const bk = add(this.torsoBody, new THREE.BoxGeometry(0.026, 0.024, 0.01), brassMetal);
      bk.position.set(s * 0.06, 0.225, 0.268);
    }
    add(this.torsoBody, loft([
      { p: [-0.16, 0.43, 0.165], w: 0.047, h: 0.047 },
      { p: [0, 0.432, 0.165], w: 0.052, h: 0.052 },
      { p: [0.16, 0.43, 0.165], w: 0.047, h: 0.047 },
    ], { segments: 24, steps: 24, round: 0.008, wrinkle: (v, a) => 1 + 0.03 * Math.sin(a * 2 + 0.6) + 0.015 * Math.sin(v * 40) }), bedrollCanvas);
    for (const s of SIDES) {
      const tie = add(this.torsoBody, new THREE.TorusGeometry(0.053, 0.006, 8, 24), darkLeather);
      tie.rotation.y = Math.PI * 0.5;
      tie.position.set(s * 0.095, 0.431, 0.165);
    }
    add(this.torsoBody, loft([
      { p: [0, 0.452, -0.006], w: 0.108, h: 0.09, hb: 0.088 },
      { p: [0, 0.492, -0.014], w: 0.094, h: 0.086, hb: 0.084 },
      { p: [0, 0.525, -0.018], w: 0.08, h: 0.074, hb: 0.074 },
    ], { up: BACK, segments: 28, steps: 14, round: 0.01, wrinkle: (v, a) => 1 + 0.04 * Math.sin(v * 16 + a * 2) }), scarfCrimson);

    // Wind-rippling scarf tails & split jacket coattails (animated per frame)
    const scarfClothA = createWindClothGeometry(0.076, 0.105, 0.40, 2, 7, 0.018);
    const scarfClothB = createWindClothGeometry(0.072, 0.098, 0.36, 2, 7, 0.016);
    this.scarfGeoA = this.addGeo(scarfClothA.geo);
    this.scarfGeoB = this.addGeo(scarfClothB.geo);
    this.scarfBasePosA = scarfClothA.basePos;
    this.scarfBasePosB = scarfClothB.basePos;
    this.scarfTailA = new THREE.Mesh(this.scarfGeoA, scarfCrimson);
    this.scarfTailA.position.set(-0.044, 0.515, 0.062);
    this.scarfTailB = new THREE.Mesh(this.scarfGeoB, scarfCrimson);
    this.scarfTailB.position.set(0.044, 0.505, 0.062);

    const tailCloth = createWindClothGeometry(0.145, 0.185, 0.26, 3, 6, 0.022);
    this.jacketTailGeo = this.addGeo(tailCloth.geo);
    this.jacketTailBasePos = tailCloth.basePos;
    const jacketTailMat = this.addMat(
      createEntitySurfaceMaterial(
        {
          map: leatherPbr.map,
          normalMap: leatherPbr.normalMap,
          normalScale: new THREE.Vector2(0.65, 0.65),
          roughnessMap: leatherPbr.roughnessMap,
          color: 0xffffff,
          roughness: 0.92,
          metalness: 0.03,
          envMapIntensity: 0.42,
          side: THREE.DoubleSide,
        },
        { sheen: 0.18, sheenRoughness: 0.86, sheenColor: new THREE.Color(0xc89e76) }
      )
    );
    this.jacketTailL = new THREE.Mesh(this.jacketTailGeo, jacketTailMat);
    this.jacketTailL.position.set(-0.078, 0.035, 0.1);
    this.jacketTailL.castShadow = true;
    this.jacketTailR = new THREE.Mesh(this.jacketTailGeo, jacketTailMat);
    this.jacketTailR.position.set(0.078, 0.035, 0.1);
    this.jacketTailR.castShadow = true;
    this.torsoGroup.add(this.scarfTailA, this.scarfTailB, this.jacketTailL, this.jacketTailR);

    // --- MOTOCROSS HELMET, GOGGLES & PEAK ---
    this.headGroup.position.set(0, 0.59, -0.02);
    this.headGroup.rotation.x = -0.22;
    this.torsoGroup.add(this.headGroup);

    const helmetTex = this.addTex(createHelmetGraphicsTexture(this.livery));
    const helmetShell = this.addMat(
      createEntitySurfaceMaterial(
        { map: helmetTex, color: 0xffffff, roughness: 0.4, metalness: 0.02, envMapIntensity: 0.52 },
        { clearcoat: 0.35, clearcoatRoughness: 0.3 }
      )
    );
    add(this.headGroup, createHelmetShellGeometry(), helmetShell);
    // Dark padded interior seen through the eye port
    const liner = add(this.headGroup, new THREE.SphereGeometry(0.128, 24, 18), armorPolymer);
    liner.scale.set(0.94, 1.0, 1.12);
    // Rubber edge trim around the eye port and neck roll
    add(this.headGroup, loft([
      { p: [0, -0.128, 0.0], w: 0.108, h: 0.122, hb: 0.118 },
      { p: [0, -0.146, 0.0], w: 0.1, h: 0.112, hb: 0.108 },
    ], { up: BACK, segments: 30, steps: 3, round: 0.006 }), armorPolymer);
    // Goggles: frame, mirrored lens and strap, wrapped around the face
    const wrap = (r: number, y: number, span: number): Vec3[] =>
      [-1, -0.5, 0, 0.5, 1].map((k): Vec3 => [Math.sin(k * span) * r * 0.9, y, -Math.cos(k * span) * r * 1.12]);
    add(this.headGroup, panel([wrap(0.135, 0.068, 1.05), wrap(0.141, 0.022, 1.12), wrap(0.134, -0.026, 1.0)], 0.018, { segU: 26, segV: 8 }), armorPolymer);
    add(this.headGroup, panel([wrap(0.146, 0.054, 0.86), wrap(0.152, 0.022, 0.92), wrap(0.146, -0.012, 0.82)], 0.006, { segU: 26, segV: 8 }), goggleIridium);
    add(this.headGroup, panel([
      [-1, -0.5, 0, 0.5, 1].map((k): Vec3 => [Math.sin(k * 1.95) * 0.143, 0.042, Math.cos(k * 1.95) * 0.172]),
      [-1, -0.5, 0, 0.5, 1].map((k): Vec3 => [Math.sin(k * 1.95) * 0.146, 0.018, Math.cos(k * 1.95) * 0.176]),
      [-1, -0.5, 0, 0.5, 1].map((k): Vec3 => [Math.sin(k * 1.95) * 0.144, -0.004, Math.cos(k * 1.95) * 0.173]),
    ], 0.005, { segU: 34, segV: 4 }), helmetStripe);
    // Peak, chin vent and side screws
    const peakRow = (y: number, z: number, w: number, droop: number): Vec3[] => [
      [-w, y - droop, z], [-w * 0.6, y - droop * 0.2, z], [0, y, z], [w * 0.6, y - droop * 0.2, z], [w, y - droop, z],
    ];
    add(this.headGroup, panel([
      peakRow(0.128, -0.3, 0.062, 0.012),
      peakRow(0.14, -0.24, 0.084, 0.03),
      peakRow(0.138, -0.15, 0.104, 0.05),
      peakRow(0.134, -0.06, 0.112, 0.07),
    ], 0.006, { segU: 18, segV: 16 }), helmetStripe);
    for (let i = 0; i < 4; i++) {
      const slot = add(this.headGroup, new THREE.BoxGeometry(0.058 - Math.abs(i - 1.5) * 0.008, 0.0065, 0.014), armorPolymer);
      slot.position.set(0, -0.052 - i * 0.015, -0.232 + i * 0.004);
    }
    for (const s of SIDES) {
      const screw = add(this.headGroup, new THREE.CylinderGeometry(0.011, 0.011, 0.01, 14), buckleAlum);
      screw.rotation.z = Math.PI * 0.5;
      screw.position.set(s * 0.134, 0.075, -0.035);
    }

    // Tucked motocross helmet eye anchor so handlebars, rally dash, left hand on grip & right gun hand frame Helmet Cam cleanly
    this.helmetCamAnchor.position.set(0, -0.09, -0.10);
    this.headGroup.add(this.helmetCamAnchor);

    /** Gloved fingers curling around a cylinder that runs along `axis`, starting & ending at the given angles. */
    const curledFinger = (parent: THREE.Object3D, centre: Vec3, axis: 'x' | 'y', gripR: number, r: number, from: number, to: number) => {
      const pts = [0, 0.25, 0.5, 0.75, 1].map((t): Vec3 => {
        const a = from + (to - from) * t;
        const reach = gripR + r * (1.05 - 0.15 * t);
        return axis === 'x'
          ? [centre[0], centre[1] + Math.sin(a) * reach, centre[2] + Math.cos(a) * reach]
          : [centre[0] + Math.sin(a) * reach, centre[1], centre[2] + Math.cos(a) * reach];
      });
      add(parent, rod(pts, [r * 1.08, r * 1.05, r, r * 0.95, r * 0.86], {
        segments: 12, steps: 14, up: axis === 'x' ? [1, 0, 0] : [0, 1, 0], wrinkle: (v) => 1 - 0.07 * Math.exp(-Math.pow((((v * 3) % 1) - 0.5) / 0.13, 2)),
      }), gloveLeather);
      // Knuckle armour
      const k = add(parent, new THREE.SphereGeometry(r * 0.95, 10, 8), armorPolymer);
      k.position.set(pts[1][0], pts[1][1], pts[1][2]);
      k.scale.setScalar(1.12);
    };

    // --- LEFT ARM (2-bone IK: upper arm 0.36 m, forearm 0.38 m, both along local -Z) ---
    this.leftArmGroup.position.set(-0.21, 0.4, -0.02);
    this.torsoGroup.add(this.leftArmGroup);
    this.leftArmGroup.add(this.leftUpperArm, this.leftForeArm);
    add(this.leftUpperArm, loft([
      { p: [0, 0, 0.03], w: 0.062, h: 0.064 },
      { p: [0, 0, -0.06], w: 0.064, h: 0.066 },
      { p: [0, 0, -0.2], w: 0.056, h: 0.058 },
      { p: [0, 0, -0.35], w: 0.05, h: 0.051 },
    ], { segments: 26, steps: 34, round: 0.03, wrinkle: folds(0.95, 0.035) }), jacketLeather);
    const elbowPad = (parent: THREE.Object3D, p: Vec3) => {
      const pad = add(parent, new THREE.SphereGeometry(0.053, 18, 12), armorPolymer);
      pad.position.set(...p);
      pad.scale.set(0.98, 0.98, 1.2);
    };
    elbowPad(this.leftUpperArm, [0, 0.004, -0.355]);
    add(this.leftForeArm, loft([
      { p: [0, 0, 0.0], w: 0.05, h: 0.051 },
      { p: [0, 0, -0.08], w: 0.054, h: 0.055 },
      { p: [0, 0, -0.2], w: 0.045, h: 0.044 },
      { p: [0, 0, -0.3], w: 0.036, h: 0.034 },
    ], { segments: 26, steps: 34, round: 0.02, wrinkle: folds(0.05, 0.035) }), jacketLeather);
    const cuff = (parent: THREE.Object3D, a: Vec3, b: Vec3) => {
      add(parent, loft([
        { p: a, w: 0.041, h: 0.038 },
        { p: b, w: 0.035, h: 0.031 },
      ], { n: 2.3, segments: 22, round: 0.004 }), gloveLeather);
    };
    cuff(this.leftForeArm, [0, 0, -0.275], [0, 0, -0.335]);

    // Hand centred on the rubber grip, which runs along local X
    const leftHand = new THREE.Group();
    leftHand.position.set(0, 0, -0.38);
    leftHand.rotation.y = -0.22;
    this.leftForeArm.add(leftHand);
    add(leftHand, loft([
      { p: [0, 0.012, 0.06], w: 0.034, h: 0.024 },
      { p: [0, 0.026, 0.03], w: 0.044, h: 0.02 },
      { p: [0, 0.034, -0.004], w: 0.046, h: 0.0145 },
    ], { n: 2.6, segments: 22, round: 0.012 }), gloveLeather);
    for (let f = 0; f < 4; f++) {
      // Two fingers cover the clutch lever, the others wrap the grip
      const onLever = f >= 2;
      curledFinger(leftHand, [-0.034 + f * 0.0225, 0, onLever ? -0.012 : 0], 'x', 0.024, 0.0108, Math.PI * 0.62, onLever ? Math.PI * 1.22 : Math.PI * 1.5);
    }
    add(leftHand, rod([[0.03, 0.016, 0.04], [0.05, -0.008, 0.032], [0.052, -0.032, 0.012], [0.046, -0.034, -0.012]], [0.0135, 0.013, 0.012, 0.0105], { segments: 12, steps: 12, up: [1, 0, 0] }), gloveLeather);

    // --- RIGHT ARM, GLOVED HAND & FRONTIER .44 REVOLVER ---
    this.rightArmPivot.position.set(0.21, 0.4, -0.03);
    this.torsoGroup.add(this.rightArmPivot);
    add(this.rightArmPivot, loft([
      { p: [0, 0, 0.03], w: 0.062, h: 0.064 },
      { p: [0.004, -0.004, -0.06], w: 0.062, h: 0.063 },
      { p: [0.012, -0.015, -0.17], w: 0.053, h: 0.053 },
      { p: [0.016, -0.02, -0.25], w: 0.051, h: 0.051 },
      { p: [0.017, -0.021, -0.33], w: 0.05, h: 0.049 },
      { p: [0.018, -0.022, -0.43], w: 0.036, h: 0.035 },
    ], { segments: 28, steps: 56, round: 0.03, wrinkle: folds(0.54, 0.03, 11) }), jacketLeather);
    elbowPad(this.rightArmPivot, [0.016, -0.026, -0.25]);
    cuff(this.rightArmPivot, [0.018, -0.022, -0.405], [0.018, -0.024, -0.468]);

    // Hand wraps the near-vertical pistol grip
    const rightHand = new THREE.Group();
    rightHand.position.set(0.018, -0.03, -0.5);
    this.rightArmPivot.add(rightHand);
    const gripHold = new THREE.Group();
    gripHold.rotation.x = 0.28;
    rightHand.add(gripHold);
    add(gripHold, loft([
      { p: [0.004, 0.004, 0.052], w: 0.026, h: 0.036 },
      { p: [0.013, 0.002, 0.026], w: 0.0185, h: 0.041 },
      { p: [0.026, 0.0, 0.0], w: 0.012, h: 0.038 },
    ], { n: 2.6, segments: 22, round: 0.012 }), gloveLeather);
    for (let f = 0; f < 3; f++) {
      curledFinger(gripHold, [0, 0.012 - f * 0.0225, 0], 'y', 0.022, 0.0108, Math.PI * 0.42, Math.PI * 1.42);
    }
    add(rightHand, rod([[0.028, 0.026, 0.014], [0.03, 0.03, -0.02], [0.022, 0.024, -0.05], [0.008, 0.018, -0.062]], [0.012, 0.0112, 0.0105, 0.0095], { segments: 12, steps: 12 }), gloveLeather);
    add(rightHand, rod([[-0.004, 0.022, 0.044], [-0.026, 0.034, 0.026], [-0.029, 0.042, -0.006], [-0.026, 0.044, -0.026]], [0.0145, 0.0135, 0.012, 0.0105], { segments: 12, steps: 12 }), gloveLeather);

    const pistol = new THREE.Group();
    pistol.position.set(0.018, 0.008, -0.53);
    this.rightArmPivot.add(pistol);
    add(pistol, loft([
      { p: [0, 0.03, 0.048], w: 0.0155, h: 0.03 },
      { p: [0, 0.03, 0.006], w: 0.0185, h: 0.036 },
      { p: [0, 0.03, -0.085], w: 0.0185, h: 0.036 },
    ], { n: 4.5, segments: 24, round: 0.003 }), gunBluedSteel);
    const gunBarrel = add(pistol, new THREE.CylinderGeometry(0.0165, 0.0175, 0.22, 8), gunBluedSteel);
    gunBarrel.rotation.set(Math.PI * 0.5, Math.PI / 8, 0);
    gunBarrel.position.set(0, 0.046, -0.195);
    const bore = add(pistol, new THREE.CylinderGeometry(0.0085, 0.0085, 0.004, 14), armorPolymer);
    bore.rotation.x = Math.PI * 0.5;
    bore.position.set(0, 0.046, -0.3045);
    add(pistol, rod([[0.0, 0.022, -0.09], [0.0, 0.022, -0.27]], 0.0095), gunBluedSteel);
    const rib = add(pistol, new THREE.BoxGeometry(0.011, 0.007, 0.3), gunBluedSteel);
    rib.position.set(0, 0.0655, -0.15);
    const sight = add(pistol, new THREE.BoxGeometry(0.005, 0.016, 0.022), brassMetal);
    sight.position.set(0, 0.075, -0.285);
    const guard = add(pistol, new THREE.TorusGeometry(0.022, 0.0035, 8, 24), brassMetal);
    guard.rotation.y = Math.PI * 0.5;
    guard.position.set(0, -0.015, -0.046);
    add(pistol, rod([[0, 0.0, -0.04], [0, -0.014, -0.048], [0, -0.024, -0.042]], 0.0032), gunBluedSteel);
    add(pistol, loft([
      { p: [0, 0.006, 0.02], w: 0.0155, h: 0.024 },
      { p: [0, -0.04, 0.032], w: 0.0175, h: 0.023 },
      { p: [0, -0.094, 0.052], w: 0.0185, h: 0.029 },
    ], { up: BACK, n: 2.6, segments: 20, round: 0.006 }), gunWalnut);

    this.revolverCylinder = new THREE.Group();
    this.revolverCylinder.position.set(0, 0.036, -0.035);
    pistol.add(this.revolverCylinder);
    const fluted = Array.from({ length: 48 }, (_, i) => {
      const a = (i / 48) * Math.PI * 2;
      const r = 0.0295 - 0.0045 * Math.pow(Math.max(0, Math.cos(a * 6)), 4);
      return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
    });
    const drum = add(this.revolverCylinder, new THREE.ExtrudeGeometry(new THREE.Shape(fluted), { depth: 0.062, bevelEnabled: true, bevelSize: 0.0012, bevelThickness: 0.0015, bevelSegments: 2 }), gunBluedSteel);
    drum.position.z = -0.031;
    for (let c = 0; c < 6; c++) {
      const ca = (c / 6) * Math.PI * 2 + Math.PI / 6;
      const round = add(this.revolverCylinder, new THREE.CylinderGeometry(0.0068, 0.0068, 0.07, 12), brassMetal);
      round.rotation.x = Math.PI * 0.5;
      round.position.set(Math.cos(ca) * 0.0175, Math.sin(ca) * 0.0175, 0.0015);
    }
    this.revolverHammer = new THREE.Mesh(
      this.addGeo(rod([[0, -0.02, 0], [0, 0.008, 0.004], [0, 0.022, 0.018]], [0.006, 0.0055, 0.0045])),
      armorPolymer
    );
    this.revolverHammer.position.set(0, 0.062, 0.042);
    pistol.add(this.revolverHammer);
    this.pistolMuzzleAnchor.position.set(0, 0.046, -0.32);
    pistol.add(this.pistolMuzzleAnchor);

    // --- LEGS: riding pants, knee guards & buckled MX boots ---
    const buildLeg = (s: -1 | 1, group: THREE.Group) => {
      group.position.set(s * 0.12, -0.02, 0.0);
      this.riderGroup.add(group);
      add(group, loft([
        { p: [0, 0.0, 0.05], w: 0.082, h: 0.09 },
        { p: [s * 0.02, -0.06, -0.04], w: 0.084, h: 0.088 },
        { p: [s * 0.055, -0.16, -0.15], w: 0.072, h: 0.076 },
        { p: [s * 0.075, -0.235, -0.215], w: 0.06, h: 0.064 },
      ], { segments: 28, steps: 36, round: 0.04, wrinkle: folds(0.9, 0.017, 5) }), denimPants);
      add(group, loft([
        { p: [s * 0.075, -0.215, -0.215], w: 0.06, h: 0.062 },
        { p: [s * 0.072, -0.29, -0.185], w: 0.063, h: 0.066 },
        { p: [s * 0.068, -0.35, -0.16], w: 0.064, h: 0.066 },
      ], { up: BACK, segments: 26, steps: 16, round: 0.03, wrinkle: folds(0.2, 0.03, 4) }), denimPants);
      add(group, panel([
        [[s * 0.075 - 0.044, -0.17, -0.245], [s * 0.075, -0.16, -0.276], [s * 0.075 + 0.044, -0.17, -0.245]],
        [[s * 0.075 - 0.058, -0.235, -0.25], [s * 0.075, -0.235, -0.296], [s * 0.075 + 0.058, -0.235, -0.25]],
        [[s * 0.072 - 0.046, -0.32, -0.222], [s * 0.072, -0.325, -0.258], [s * 0.072 + 0.046, -0.32, -0.222]],
      ], 0.01, { segU: 12, segV: 12 }), armorPolymer);
      // Boot shaft, ankle & foot
      add(group, loft([
        { p: [s * 0.068, -0.31, -0.176], w: 0.066, h: 0.07 },
        { p: [s * 0.064, -0.39, -0.14], w: 0.064, h: 0.068 },
        { p: [s * 0.058, -0.47, -0.108], w: 0.052, h: 0.056 },
        { p: [s * 0.056, -0.53, -0.094], w: 0.048, h: 0.058 },
      ], { up: BACK, n: 2.5, segments: 26, steps: 26, round: 0.008 }), bootDark);
      add(group, loft([
        { p: [s * 0.056, -0.532, -0.04], w: 0.038, h: 0.045, hb: 0.03 },
        { p: [s * 0.056, -0.53, -0.11], w: 0.045, h: 0.05, hb: 0.034 },
        { p: [s * 0.058, -0.54, -0.2], w: 0.049, h: 0.034, hb: 0.026 },
        { p: [s * 0.058, -0.545, -0.275], w: 0.042, h: 0.022, hb: 0.02 },
      ], { n: 2.7, segments: 26, steps: 24, round: 0.02 }), bootDark);
      add(group, loft([
        { p: [s * 0.056, -0.568, -0.025], w: 0.04, h: 0.009 },
        { p: [s * 0.057, -0.568, -0.16], w: 0.053, h: 0.01 },
        { p: [s * 0.058, -0.564, -0.29], w: 0.042, h: 0.008 },
      ], { n: 3.4, segments: 20, steps: 14, round: 0.012 }), armorPolymer);
      // Shin plate, side plates & buckles
      add(group, panel([
        [[s * 0.068 - 0.046, -0.318, -0.226], [s * 0.068, -0.31, -0.252], [s * 0.068 + 0.046, -0.318, -0.226]],
        [[s * 0.063 - 0.046, -0.4, -0.188], [s * 0.063, -0.4, -0.213], [s * 0.063 + 0.046, -0.4, -0.188]],
        [[s * 0.057 - 0.036, -0.48, -0.152], [s * 0.057, -0.485, -0.172], [s * 0.057 + 0.036, -0.48, -0.152]],
      ], 0.008, { segU: 12, segV: 12 }), bootPlate);
      for (let b = 0; b < 3; b++) {
        const y = -0.35 - b * 0.066;
        const z = -0.158 + b * 0.03;
        const x = s * (0.066 - b * 0.004);
        add(group, rod([[x + s * 0.03, y + 0.004, z - 0.058], [x + s * 0.062, y, z - 0.026], [x + s * 0.067, y - 0.003, z + 0.012]], 0.0065, { steps: 10 }), bootPlate);
        const clasp = add(group, new THREE.BoxGeometry(0.009, 0.02, 0.032), buckleAlum);
        clasp.position.set(x + s * 0.069, y - 0.002, z - 0.006);
      }
    };
    buildLeg(-1, this.leftLegGroup);
    buildLeg(1, this.rightLegGroup);

    // Keep helmetStripe & goggleIridium out of swatches so their clearcoat/iridium emissive survive bakeJoint!
    for (const m of [brassMetal, armorPolymer, buckleAlum, gloveLeather, darkLeather, bootDark, bootPlate, bedrollCanvas]) {
      this.swatches.add(m);
    }
  }

  /** Collapses every joint's static parts into one mesh per material (see ModelGeometry.bakeJoint). */
  private bakeModel(): void {
    const hardware = this.addMat(createHardwareMaterial());
    const joints: THREE.Object3D[] = [
      this.chassisGroup, this.steeringGroup, this.frontForkLower, this.frontWheel, this.rearSwingarm, this.rearWheel,
      this.riderGroup, this.hipsGroup, this.torsoGroup, this.torsoBody, this.headGroup,
      this.leftArmGroup, this.leftUpperArm, this.leftForeArm, this.rightArmPivot, this.revolverCylinder,
      this.leftLegGroup, this.rightLegGroup,
    ];
    const keep = new Set<THREE.Object3D>([
      ...joints, this.contactShadow, this.revolverHammer, this.scarfTailA, this.scarfTailB, this.jacketTailL, this.jacketTailR,
    ]);
    this.root.updateMatrixWorld(true);
    for (const joint of joints) {
      bakeJoint(joint, keep, this.swatches, hardware, (g) => this.addGeo(g));
    }
    for (const m of this.materials) {
      const std = m as THREE.MeshStandardMaterial;
      if (std.isMeshStandardMaterial && std !== this.tailLightMat) applyTrailDust(std, 0.42);
    }
  }

  createOutlaw(): OutlawBike {
    const root = this.root.clone(true);
    // Ensure Outlaw bikes never clone headless/torsoless when built while player is in Helmet Cam!
    root.traverse((o) => {
      o.visible = true;
    });
    // clone() keeps the hierarchy's order, so parts can be matched up by position
    const mine: THREE.Object3D[] = [];
    const theirs: THREE.Object3D[] = [];
    this.root.traverse((o) => mine.push(o));
    root.traverse((o) => theirs.push(o));
    const twin = (o: THREE.Object3D) => theirs[mine.indexOf(o)];

    const dark = new Map<THREE.Material, THREE.Material>();
    const darken = (m: THREE.Material): THREE.Material => {
      const std = m as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) return m;
      if (std === this.tailLightMat) {
        let copy = dark.get(m) as THREE.MeshStandardMaterial | undefined;
        if (!copy) {
          copy = std.clone();
          copy.emissiveIntensity = 1.3;
          dark.set(m, copy);
        }
        return copy;
      }
      let copy = dark.get(m) as THREE.MeshStandardMaterial | undefined;
      if (!copy) {
        copy = std.clone();
        copy.color.multiply(OUTLAW_TINT);
        // Material.clone() leaves these behind, and with them the dust, haze & shadow code
        copy.onBeforeCompile = std.onBeforeCompile;
        copy.customProgramCacheKey = std.customProgramCacheKey;
        dark.set(m, copy);
      }
      return copy;
    };
    for (const o of theirs) {
      o.visible = true;
      if (o instanceof THREE.Mesh) {
        o.material = Array.isArray(o.material) ? o.material.map(darken) : darken(o.material);
      }
    }
    root.visible = false;
    return {
      root,
      frontWheel: twin(this.frontWheel),
      rearWheel: twin(this.rearWheel),
      dispose: () => dark.forEach((m) => m.dispose()),
    };
  }

  triggerRecoil(): void {
    this.pistolRecoil = 1.0;
    this.cylinderTargetAngle += Math.PI / 3;
  }

  updateVisuals(
    dt: number,
    speed: number,
    steerVisual: number,
    frontComp: number,
    rearComp: number,
    stuntPose: RiderStuntPose,
    aimWorldTarget: THREE.Vector3,
    grounded = true,
    braking = false,
    onWoodBridge = false,
    wheelSpin = 0,
    rearLock = 0,
    driftAngle = 0,
    health01 = 1
  ): void {
    this.windClock += dt;

    // Independent front & rear wheel spin: rear rips faster under wheelspin and locks under heavy braking!
    const targetFrontSpeed = grounded ? speed : this.frontWheelSpeed * Math.exp(-1.2 * dt);
    this.frontWheelSpeed += (targetFrontSpeed - this.frontWheelSpeed) * Math.min(1, dt * 18);
    const targetRearSpeed = grounded
      ? Math.max(0, speed * (1 - rearLock * 0.84) + wheelSpin * 24.0)
      : braking
        ? 0
        : Math.max(0, this.rearWheelSpeed * Math.exp(-1.5 * dt) + wheelSpin * 20.0 * Math.min(1, dt * 5));
    this.rearWheelSpeed += (targetRearSpeed - this.rearWheelSpeed) * Math.min(1, dt * (grounded ? 20 : 12));

    this.frontWheelAngle = (this.frontWheelAngle - (this.frontWheelSpeed / 0.34) * dt) % (Math.PI * 2);
    this.rearWheelAngle = (this.rearWheelAngle - (this.rearWheelSpeed / 0.33) * dt) % (Math.PI * 2);
    this.frontWheel.rotation.x = this.frontWheelAngle;
    this.rearWheel.rotation.x = this.rearWheelAngle;

    // Steering with authentic motocross counter-steer into sideways drifts + suspension compression & plank chatter
    const barAngle = THREE.MathUtils.clamp(-steerVisual * 0.34 + driftAngle * 0.68, -0.52, 0.52);
    this.steeringGroup.rotation.y = barAngle;
    const plankRattle =
      grounded && onWoodBridge && speed > 4
        ? Math.sin(this.windClock * (24 + speed * 1.4)) * 0.016 * Math.min(1, speed / 22)
        : 0;
    this.frontForkLower.position.y = -0.58 + frontComp * 0.16 + plankRattle;
    this.rearSwingarm.rotation.x = -rearComp * 0.24 + plankRattle * 0.8;

    // Contact shadow grounds tires on planks/sand and fades smoothly during big air
    const targetShadowOp = grounded ? 0.72 : 0.0;
    this.contactShadowMat.opacity += (targetShadowOp - this.contactShadowMat.opacity) * (1 - Math.exp(-14 * dt));
    this.contactShadow.visible = this.contactShadowMat.opacity > 0.02;

    // Brake light intensifies cleanly when braking
    this.tailLightMat.emissiveIntensity = braking ? 3.8 : 1.3;
    this.updateDamage(dt, health01);

    // Smoothly blend stunt limb poses
    const targetNac = stuntPose === 'nacnac' ? 1 : 0;
    const targetSup = stuntPose === 'superman' ? 1 : 0;
    const blendRate = Math.min(1, dt * 11.0);
    this.nacBlend += (targetNac - this.nacBlend) * blendRate;
    this.superBlend += (targetSup - this.superBlend) * blendRate;
    this.heelBlend += ((stuntPose === 'heelclicker' ? 1 : 0) - this.heelBlend) * blendRate;

    // Dynamic rider body lean into turns + stunt poses (tame extreme Superman torso pitch in Helmet Cam)
    const fpStuntScale = this.isFirstPerson ? 0.35 : 1.0;
    this.riderGroup.position.set(
      0,
      0.92 + this.superBlend * 0.14 * fpStuntScale,
      0.18 + this.superBlend * 0.65 * fpStuntScale
    );
    this.torsoGroup.rotation.x = 0.30 + (this.superBlend * 0.95 + this.heelBlend * 0.5) * fpStuntScale;
    this.torsoGroup.rotation.z = (-steerVisual * 0.24 + this.nacBlend * 0.22) * (this.isFirstPerson ? 0.45 : 1.0);

    // Live vertex-rippling wind cloth on bandana tails & split gunslinger jacket coattails (skip when hidden in Helmet Cam)
    if (!this.isFirstPerson) {
      const windSpeed = 0.25 + Math.min(1.0, speed / 26.0);
      const flutterA = Math.sin(this.windClock * (11.0 + windSpeed * 12.0)) * 0.18 * windSpeed;
      const flutterB = Math.cos(this.windClock * (13.5 + windSpeed * 11.0) + 1.1) * 0.20 * windSpeed;
      // Negative pitch swings hanging cloth out behind the rider
      this.scarfTailA.rotation.set(-(0.62 + windSpeed * 0.56 + flutterA), flutterB * 0.45 - steerVisual * 0.22, -0.16);
      this.scarfTailB.rotation.set(-(0.68 + windSpeed * 0.52 - flutterB), flutterA * 0.45 - steerVisual * 0.22, 0.16);
      this.deformClothRibbon(this.scarfGeoA, this.scarfBasePosA, 0.40, windSpeed, steerVisual, 0.0, 0.046);
      this.deformClothRibbon(this.scarfGeoB, this.scarfBasePosB, 0.36, windSpeed, steerVisual, 1.9, 0.042);

      const coatLift = 0.36 + windSpeed * 0.44 + (grounded ? 0 : 0.18);
      this.jacketTailL.rotation.set(-(coatLift + flutterA * 0.4), -0.14 - steerVisual * 0.16, 0.08 + windSpeed * 0.08);
      this.jacketTailR.rotation.set(-(coatLift - flutterB * 0.4), 0.14 - steerVisual * 0.16, -0.08 - windSpeed * 0.08);
      this.deformClothRibbon(this.jacketTailGeo, this.jacketTailBasePos, 0.26, windSpeed, steerVisual, 0.8, 0.026);
    }

    // Legs stretch back in Superman or swing right leg across seat in Nac-Nac
    // Heel clicker kicks both legs up behind, then clicks them together
    const click = this.heelBlend * (0.5 + 0.5 * Math.sin(this.windClock * 22));
    this.leftLegGroup.rotation.x = this.superBlend * 1.25 + this.heelBlend * 1.45;
    this.leftLegGroup.rotation.z = -this.nacBlend * 0.2 - this.heelBlend * 0.26 + click * 0.22;
    this.rightLegGroup.rotation.x = this.superBlend * 1.28 + this.nacBlend * 0.55 + this.heelBlend * 1.45;
    this.rightLegGroup.rotation.z = this.nacBlend * 0.95 + this.heelBlend * 0.26 - click * 0.22;

    // Update world matrices once so live handlebar steering & torso lean feed exact 2-bone Left Arm IK
    this.root.updateMatrixWorld(true);
    this.solveLeftArmHandlebarIK();

    // Smoothly index revolver cylinder & snap hammer on shot recoil
    this.pistolRecoil = Math.max(0, this.pistolRecoil - dt * 9.5);
    this.cylinderCurAngle += (this.cylinderTargetAngle - this.cylinderCurAngle) * Math.min(1, dt * 22);
    this.revolverCylinder.rotation.z = this.cylinderCurAngle;
    this.revolverHammer.rotation.x = -0.45 + this.pistolRecoil * 0.65;

    // Ergonomic first-person right-shoulder placement so full leather forearm, gloved hand & revolver frame lower-right cleanly
    if (this.isFirstPerson) {
      this.rightArmPivot.position.set(0.24, 0.35, -0.03);
    } else {
      this.rightArmPivot.position.set(0.21, 0.40, -0.03);
    }

    // Aim right pistol arm cleanly toward aimed 3D world point (zero heap allocation)
    this.rightArmPivot.updateWorldMatrix(true, false);
    const localTarget = this.torsoGroup.worldToLocal(this.tmpAimLocal.copy(aimWorldTarget));
    const pivotPos = this.rightArmPivot.position;
    const dir = localTarget.sub(pivotPos).normalize();

    const aimYaw = Math.atan2(-dir.x, -dir.z);
    const horizDist = Math.hypot(dir.x, dir.z) || 0.001;
    const aimPitch = Math.atan2(dir.y, horizDist);

    const maxYaw = this.isFirstPerson ? 1.12 : 1.35;
    const clampedYaw = THREE.MathUtils.clamp(aimYaw, -maxYaw, maxYaw);
    const clampedPitch = THREE.MathUtils.clamp(aimPitch, -0.95, 1.20);

    this.rightArmPivot.rotation.set(
      clampedPitch + this.pistolRecoil * 0.28,
      clampedYaw,
      0,
      'YXZ'
    );
  }

  private deformClothRibbon(
    geo: THREE.BufferGeometry,
    basePos: Float32Array,
    length: number,
    windSpeed: number,
    steerVisual: number,
    phaseOffset: number,
    amp: number
  ): void {
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const invLen = 1.0 / Math.max(0.05, length);
    const freq = 14.5 + windSpeed * 11.0;
    for (let i = 0; i < posAttr.count; i++) {
      const i3 = i * 3;
      const bx = basePos[i3];
      const by = basePos[i3 + 1];
      const bz = basePos[i3 + 2];
      const vFrac = THREE.MathUtils.clamp(-by * invLen, 0, 1);
      const env = vFrac * vFrac;
      const wave1 = Math.sin(this.windClock * freq - vFrac * 5.6 + phaseOffset + bx * 6.0);
      const wave2 = Math.cos(this.windClock * (freq * 0.73) - vFrac * 3.8 + phaseOffset * 1.4);
      arr[i3] = bx + (-steerVisual * 0.08 + wave2 * amp * 0.48) * env * windSpeed;
      arr[i3 + 1] = by;
      arr[i3 + 2] = bz + (wave1 * amp + wave2 * amp * 0.35) * env * windSpeed;
    }
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
  }

  /**
   * Exact analytical 2-bone IK keeping the rider's left leather arm & gloved hand locked solidly
   * onto the live steered left handlebar grip across 3rd-person, Side-Scroller, and Helmet Cam.
   */
  private solveLeftArmHandlebarIK(): void {
    const L1 = 0.36;
    const L2 = 0.38;

    this.leftGripAnchor.getWorldPosition(this.tmpGripWorld);
    this.tmpGripLocal.copy(this.tmpGripWorld);
    this.torsoGroup.worldToLocal(this.tmpGripLocal);

    // Vector from leftArmGroup shoulder origin to left handlebar grip in torsoGroup space
    this.tmpShoulderToGrip.subVectors(this.tmpGripLocal, this.leftArmGroup.position);
    const rawDist = this.tmpShoulderToGrip.length();
    if (rawDist < 0.05) return;

    const clampedDist = THREE.MathUtils.clamp(rawDist, 0.14, L1 + L2 - 0.004);
    this.tmpDir.copy(this.tmpShoulderToGrip).multiplyScalar(1 / rawDist);

    // Outward-and-down motocross elbow pole vector
    this.tmpPole.set(-0.78, -0.60, 0.16).normalize();
    const dotPole = this.tmpPole.dot(this.tmpDir);
    this.tmpBend.copy(this.tmpPole).addScaledVector(this.tmpDir, -dotPole);
    if (this.tmpBend.lengthSq() < 1e-5) {
      this.tmpBend.set(-1, 0, 0);
    } else {
      this.tmpBend.normalize();
    }

    const cosA = THREE.MathUtils.clamp(
      (L1 * L1 + clampedDist * clampedDist - L2 * L2) / (2 * L1 * clampedDist),
      -1,
      1
    );
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Elbow position relative to leftArmGroup origin
    this.tmpElbow
      .copy(this.tmpDir)
      .multiplyScalar(L1 * cosA)
      .addScaledVector(this.tmpBend, L1 * sinA);

    // Orient leftUpperArm so its local -Z points from shoulder (0) -> elbow
    this.orientLimbNegZ(this.leftUpperArm, this.tmpElbow, this.tmpBend);

    // Place leftForeArm at elbow and orient local -Z from elbow -> actual grip position
    this.leftForeArm.position.copy(this.tmpElbow);
    this.tmpForeVec.subVectors(this.tmpShoulderToGrip, this.tmpElbow);
    const foreDist = this.tmpForeVec.length();
    // Tiny stretch allowance (>1.0 only at extreme full-lock steering) so glove NEVER detaches from bar
    this.leftForeArm.scale.set(1, 1, THREE.MathUtils.clamp(foreDist / L2, 0.94, 1.08));
    this.orientLimbNegZ(this.leftForeArm, this.tmpForeVec, this.upY);
  }

  private orientLimbNegZ(obj: THREE.Object3D, targetVec: THREE.Vector3, upHint: THREE.Vector3): void {
    const len = targetVec.length();
    if (len < 1e-5) return;
    // Local -Z aligns with targetVec => local +Z = -targetVec / len
    this.tmpAxisZ.copy(targetVec).multiplyScalar(-1 / len);
    this.tmpAxisX.crossVectors(upHint, this.tmpAxisZ);
    if (this.tmpAxisX.lengthSq() < 1e-5) {
      this.tmpAxisX.set(1, 0, 0);
    } else {
      this.tmpAxisX.normalize();
    }
    this.tmpAxisY.crossVectors(this.tmpAxisZ, this.tmpAxisX).normalize();
    this.tmpBasisMat.makeBasis(this.tmpAxisX, this.tmpAxisY, this.tmpAxisZ);
    obj.quaternion.setFromRotationMatrix(this.tmpBasisMat);
  }

  setFirstPersonView(active: boolean): void {
    this.isFirstPerson = active;
    this.headGroup.visible = !active;
    this.torsoBody.visible = !active;
    this.scarfTailA.visible = !active;
    this.scarfTailB.visible = !active;
    this.hipsGroup.visible = !active;
    // Keep leftArmGroup VISIBLE in Helmet Cam so rider's gloved left hand gripping the handlebar & clutch is clearly seen!
    this.leftArmGroup.visible = true;
  }

  getMuzzleWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.pistolMuzzleAnchor.updateWorldMatrix(true, false);
    return this.pistolMuzzleAnchor.getWorldPosition(out);
  }

  getHelmetCameraPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    this.helmetCamAnchor.updateWorldMatrix(true, false);
    this.helmetCamAnchor.getWorldPosition(outPos);
    this.root.getWorldQuaternion(outQuat);
    outQuat.multiply(this.helmetPitchQuat);
  }

  /** Smoke below half health (thicker as it drops) and a failing tail light below a quarter. */
  private updateDamage(dt: number, health01: number): void {
    const severity = THREE.MathUtils.clamp((0.5 - health01) / 0.5, 0, 1);
    if (severity <= 0 && !this.smoke) return;
    const smoke = (this.smoke ??= new DamageSmokeFX());
    if (!smoke.points.parent && this.root.parent) this.root.parent.add(smoke.points);
    let vx = 0;
    let vz = 0;
    if (severity > 0) {
      const px = this.tmpExhaust.x;
      const pz = this.tmpExhaust.z;
      this.exhaustAnchor.updateWorldMatrix(true, false);
      this.tmpExhaust.setFromMatrixPosition(this.exhaustAnchor.matrixWorld);
      // Respawns and the first frame jump the anchor: no velocity then
      if (dt > 0 && Math.abs(this.tmpExhaust.x - px) < 3 && Math.abs(this.tmpExhaust.z - pz) < 3) {
        vx = (this.tmpExhaust.x - px) / dt;
        vz = (this.tmpExhaust.z - pz) / dt;
      }
    }
    smoke.update(dt, severity, this.tmpExhaust.x, this.tmpExhaust.y, this.tmpExhaust.z, vx, vz);
    if (health01 < 0.25) {
      const flicker = Math.sin(this.windClock * 37) * Math.sin(this.windClock * 11.3);
      this.tailLightMat.emissiveIntensity *= flicker > 0.15 ? 1 : 0.15;
    }
  }

  /** Takes the smoke out of the scene once this bike stops being updated; it would otherwise hang frozen in the air. */
  removeSmoke(): void {
    this.smoke?.dispose();
    this.smoke = null;
  }

  dispose(): void {
    this.smoke?.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) {
      if (!t.userData?.sharedCached) t.dispose();
    }
  }
}
