import * as THREE from 'three';
import type { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import {
  applyDynamicMacroShadowProbe,
  createBrushedSteelPBR,
  createEntitySurfaceMaterial,
  createFabricWeavePBR,
  createLeatherPBR,
  createWalnutGripPBR,
} from './EntityMaterials';
import type { PistolShooter } from './PistolCombat';

const TRAIL_SEGMENTS = 26;

/**
 * Generates a high-contrast sunlit ripstop sailcloth texture for the delta hang glider wing:
 * cream/bone center, terracotta swept chevrons, charcoal leading-edge Mylar trim, #42 markings & subtle batten ribs.
 */
function createSailclothTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  // Warm bone-cream ripstop base
  ctx.fillStyle = '#efe5d1';
  ctx.fillRect(0, 0, w, h);

  // Subtle ripstop grid weave
  ctx.strokeStyle = 'rgba(120, 96, 74, 0.11)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Symmetrical swept desert-canyon livery across both wings (u=0.5 is keel centerline)
  const cx = w * 0.5;
  for (const dir of [-1, 1]) {
    // Charcoal reinforced leading-edge pocket (v near 0 = top of canvas)
    ctx.fillStyle = '#202228';
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx + dir * w * 0.5, 0);
    ctx.lineTo(cx + dir * w * 0.5, h * 0.24);
    ctx.lineTo(cx, h * 0.17);
    ctx.closePath();
    ctx.fill();

    // Terracotta burnt-orange main racing panel
    ctx.fillStyle = '#cf4d1f';
    ctx.beginPath();
    ctx.moveTo(cx + dir * w * 0.05, h * 0.19);
    ctx.lineTo(cx + dir * w * 0.48, h * 0.27);
    ctx.lineTo(cx + dir * w * 0.44, h * 0.72);
    ctx.lineTo(cx + dir * w * 0.11, h * 0.58);
    ctx.closePath();
    ctx.fill();

    // Golden sun accent stripe
    ctx.fillStyle = '#f2b83e';
    ctx.beginPath();
    ctx.moveTo(cx + dir * w * 0.09, h * 0.56);
    ctx.lineTo(cx + dir * w * 0.45, h * 0.71);
    ctx.lineTo(cx + dir * w * 0.43, h * 0.80);
    ctx.lineTo(cx + dir * w * 0.07, h * 0.65);
    ctx.closePath();
    ctx.fill();

    // Dark slate trailing-edge tip flash
    ctx.fillStyle = '#2b2d34';
    ctx.beginPath();
    ctx.moveTo(cx + dir * w * 0.34, h * 0.75);
    ctx.lineTo(cx + dir * w * 0.50, h * 0.24);
    ctx.lineTo(cx + dir * w * 0.50, h);
    ctx.lineTo(cx + dir * w * 0.32, h);
    ctx.closePath();
    ctx.fill();

    // Batten rib pockets
    ctx.strokeStyle = 'rgba(35, 24, 18, 0.34)';
    ctx.lineWidth = 3;
    for (let i = 1; i <= 6; i++) {
      const rx = cx + dir * (w * 0.065 * i);
      ctx.beginPath();
      ctx.moveTo(rx, h * 0.18);
      ctx.lineTo(rx + dir * 18, h * 0.96);
      ctx.stroke();
    }
  }

  // Center keel stripe
  ctx.fillStyle = '#202228';
  ctx.fillRect(cx - 10, 0, 20, h);
  ctx.fillStyle = '#f2b83e';
  ctx.fillRect(cx - 3, 0, 6, h);

  // Iconic #42 racing stencil on both wings
  ctx.fillStyle = '#f7efe1';
  ctx.font = '900 72px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('42', w * 0.27, h * 0.44);
  ctx.fillText('42', w * 0.73, h * 0.44);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds a cambered swept delta Rogallo sail surface in glider-local space (-Z forward, +Y up, +X right).
 * Stores undeformed vertex positions so we can animate realistic sail billow and aero-flex!
 */
function createDeltaWingGeometry(
  halfSpan: number,
  rootChord: number,
  sweepBack: number
): { geo: THREE.BufferGeometry; basePos: Float32Array; spanU: Float32Array; chordV: Float32Array } {
  const segSpan = 28; // even so center keel falls exactly on a column
  const segChord = 10;
  const cols = segSpan + 1;
  const rows = segChord + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const spanU = new Float32Array(vertCount);
  const chordV = new Float32Array(vertCount);
  const indices: number[] = [];

  for (let r = 0; r <= segChord; r++) {
    const v = r / segChord; // 0 = leading edge, 1 = trailing edge
    for (let c = 0; c <= segSpan; c++) {
      const idx = r * cols + c;
      const u = c / segSpan; // 0 = left tip, 0.5 = center keel, 1 = right tip
      const s = (u - 0.5) * 2; // -1..+1
      const absS = Math.abs(s);

      // Swept leading edge & subtly scalloped double-billow trailing edge
      const x = s * halfSpan;
      const leZ = -rootChord * 0.52 + absS * sweepBack;
      const localChord = rootChord * (1.0 - absS * 0.64) + Math.sin(absS * Math.PI) * 0.28;
      // Classic Rogallo trailing-edge scallop: slightly curved back toward keel & tips
      const scallop = Math.sin(absS * Math.PI) * 0.14 * v * v;
      const z = leZ + v * localChord - scallop;

      // Airfoil camber + dihedral anhedral washout at wingtips
      const camber = Math.sin(v * Math.PI) * (0.20 * (1 - absS * 0.45) + 0.04);
      const billow = Math.sin(absS * Math.PI) * Math.sin(v * Math.PI * 0.85) * 0.16;
      const keelCrease = (1 - Math.exp(-absS * 9)) * 0.08;
      const tipDihedral = absS * absS * 0.16;
      const washoutTwist = absS * absS * v * 0.16; // trailing edge lifts at tips for pitch stability
      const y = camber + billow + keelCrease + tipDihedral + washoutTwist;

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = 1 - v;
      spanU[idx] = absS;
      chordV[idx] = v;
    }
  }

  for (let r = 0; r < segChord; r++) {
    for (let c = 0; c < segSpan; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const basePos = new Float32Array(positions);
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return { geo, basePos, spanU, chordV };
}

function makeTubeBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  mat: THREE.Material,
  radialSegs = 8
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, radialSegs, 1);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

class WingtipTrail {
  readonly mesh: THREE.Mesh;
  private readonly points: THREE.Vector3[] = [];
  private readonly rights: THREE.Vector3[] = [];
  private readonly posAttr: THREE.BufferAttribute;
  private readonly mat: THREE.MeshBasicMaterial;
  private initialized = false;
  private sampleAccum = 0;

  constructor(color = 0xfff0cf) {
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      this.points.push(new THREE.Vector3());
      this.rights.push(new THREE.Vector3(1, 0, 0));
    }

    const vertCount = TRAIL_SEGMENTS * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      const u = i / (TRAIL_SEGMENTS - 1);
      uvs[i * 4] = 0;
      uvs[i * 4 + 1] = u;
      uvs[i * 4 + 2] = 1;
      uvs[i * 4 + 3] = u;
      if (i < TRAIL_SEGMENTS - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);

    this.mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.userData.skipFarCascade = true;
    this.mesh.userData.nonBlocking = true;
  }

  reset(tipPos: THREE.Vector3, rightDir: THREE.Vector3): void {
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      this.points[i].copy(tipPos);
      this.rights[i].copy(rightDir);
    }
    this.initialized = true;
    this.sampleAccum = 0;
    this.mat.opacity = 0;
    this.rebuildGeometry(0.06);
  }

  update(dt: number, tipPos: THREE.Vector3, rightDir: THREE.Vector3, intensity: number): void {
    if (!this.initialized) {
      this.reset(tipPos, rightDir);
      return;
    }

    this.sampleAccum += dt;
    while (this.sampleAccum >= 0.016) {
      this.sampleAccum -= 0.016;
      for (let i = TRAIL_SEGMENTS - 1; i > 0; i--) {
        this.points[i].copy(this.points[i - 1]);
        this.rights[i].copy(this.rights[i - 1]);
      }
    }
    this.points[0].copy(tipPos);
    this.rights[0].copy(rightDir);

    const targetOp = THREE.MathUtils.clamp(intensity * 0.42, 0, 0.46);
    this.mat.opacity += (targetOp - this.mat.opacity) * Math.min(1, dt * 8);
    this.mesh.visible = this.mat.opacity > 0.015;
    if (!this.mesh.visible) return;

    const baseHalfW = 0.045 + intensity * 0.095;
    this.rebuildGeometry(baseHalfW);
  }

  private rebuildGeometry(baseHalfW: number): void {
    const arr = this.posAttr.array as Float32Array;
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      const t = i / (TRAIL_SEGMENTS - 1);
      const halfW = baseHalfW * (1 - t * 0.85);
      const p = this.points[i];
      const r = this.rights[i];
      const idx = i * 6;
      arr[idx] = p.x - r.x * halfW;
      arr[idx + 1] = p.y - r.y * halfW;
      arr[idx + 2] = p.z - r.z * halfW;
      arr[idx + 3] = p.x + r.x * halfW;
      arr[idx + 4] = p.y + r.y * halfW;
      arr[idx + 5] = p.z + r.z * halfW;
    }
    this.posAttr.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

export class HangGlider implements PistolShooter {
  readonly root = new THREE.Group();
  readonly trailGroup = new THREE.Group();

  private readonly wingGeo: THREE.BufferGeometry;
  private readonly wingBasePos: Float32Array;
  private readonly wingSpanU: Float32Array;
  private readonly wingChordV: Float32Array;
  private readonly sailMat: THREE.MeshStandardMaterial;
  private readonly pilotGroup = new THREE.Group();
  private readonly riderHeadGroup = new THREE.Group();
  private readonly pistolArmPivot = new THREE.Group();
  private readonly pistolGroup = new THREE.Group();
  private readonly muzzleAnchor = new THREE.Object3D();
  private readonly cockpitAnchor = new THREE.Object3D();
  private readonly leftTipAnchor = new THREE.Object3D();
  private readonly rightTipAnchor = new THREE.Object3D();
  private readonly leftStreamer: THREE.Mesh;
  private readonly rightStreamer: THREE.Mesh;

  private readonly leftTrail = new WingtipTrail(0xffe9bc);
  private readonly rightTrail = new WingtipTrail(0xffe9bc);

  private readonly macroMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly disposables: { dispose: () => void }[] = [];

  private recoilOffset = 0;
  private flutterTime = 0;
  private smoothPilotShiftX = 0;
  private smoothPilotShiftZ = 0;

  private readonly tmpTipL = new THREE.Vector3();
  private readonly tmpTipR = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpAimLocal = new THREE.Vector3();
  private readonly tmpInvMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor() {
    const steelPBR = createBrushedSteelPBR();
    const fabricPBR = createFabricWeavePBR('#4c392b');
    const leatherPBR = createLeatherPBR();
    const gripPBR = createWalnutGripPBR();

    const track = <T extends { dispose: () => void }>(d: T): T => {
      this.disposables.push(d);
      return d;
    };
    const trackMat = <T extends THREE.MeshStandardMaterial>(m: T): T => {
      this.macroMaterials.push(m);
      this.disposables.push(m);
      return m;
    };

    const sailTex = track(createSailclothTexture());
    this.sailMat = trackMat(
      createEntitySurfaceMaterial(
        {
          map: sailTex,
          bumpMap: fabricPBR.bumpMap,
          bumpScale: 0.015,
          roughness: 0.62,
          metalness: 0.04,
          side: THREE.DoubleSide,
        },
        {
          sheen: 0.35,
          sheenRoughness: 0.65,
          sheenColor: new THREE.Color(0xffe3bd),
        }
      )
    );

    const aluMat = trackMat(
      createEntitySurfaceMaterial({
        map: steelPBR.map,
        normalMap: steelPBR.normalMap,
        roughnessMap: steelPBR.roughnessMap,
        color: 0xd9dde2,
        roughness: 0.34,
        metalness: 0.82,
      })
    );

    const darkFrameMat = trackMat(
      createEntitySurfaceMaterial({
        color: 0x262930,
        roughness: 0.42,
        metalness: 0.68,
      })
    );

    const wireMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x9aa2ab,
        roughness: 0.35,
        metalness: 0.88,
      })
    );

    const harnessMat = trackMat(
      createEntitySurfaceMaterial({
        map: fabricPBR.map,
        normalMap: fabricPBR.normalMap,
        roughnessMap: fabricPBR.roughnessMap,
        color: 0x3b2c23,
        roughness: 0.78,
      })
    );

    const jacketMat = trackMat(
      createEntitySurfaceMaterial({
        map: leatherPBR.map,
        normalMap: leatherPBR.normalMap,
        roughnessMap: leatherPBR.roughnessMap,
        color: 0x6b3b23,
        roughness: 0.72,
      })
    );

    const helmetMat = trackMat(
      createEntitySurfaceMaterial(
        {
          color: 0xd24b1d,
          roughness: 0.26,
          metalness: 0.14,
        },
        { clearcoat: 0.7, clearcoatRoughness: 0.18 }
      )
    );

    const visorMat = trackMat(
      createEntitySurfaceMaterial(
        {
          color: 0x1a202c,
          roughness: 0.08,
          metalness: 0.9,
        },
        { clearcoat: 0.9, clearcoatRoughness: 0.05 }
      )
    );

    const bandanaMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd93a1a,
        roughness: 0.78,
        side: THREE.DoubleSide,
      })
    );

    const gunSteelMat = trackMat(
      createEntitySurfaceMaterial({
        map: steelPBR.map,
        normalMap: steelPBR.normalMap,
        color: 0x3b4049,
        roughness: 0.32,
        metalness: 0.88,
      })
    );

    const gunGripMat = trackMat(
      createEntitySurfaceMaterial({
        map: gripPBR.map,
        normalMap: gripPBR.normalMap,
        color: 0x7c4623,
        roughness: 0.65,
      })
    );

    // 1. Delta Wing Sail (elevated above the prone pilot so the center of lift sits cleanly overhead)
    const halfSpan = 3.35;
    const rootChord = 2.45;
    const sweepBack = 1.85;
    const wing = createDeltaWingGeometry(halfSpan, rootChord, sweepBack);
    this.wingGeo = track(wing.geo);
    this.wingBasePos = wing.basePos;
    this.wingSpanU = wing.spanU;
    this.wingChordV = wing.chordV;

    const wingY = 0.82;
    const wingMesh = new THREE.Mesh(this.wingGeo, this.sailMat);
    wingMesh.position.y = wingY;
    wingMesh.castShadow = true;
    wingMesh.receiveShadow = true;
    this.root.add(wingMesh);

    // Key airframe points
    const nosePt = new THREE.Vector3(0, wingY + 0.02, -rootChord * 0.52);
    const tailPt = new THREE.Vector3(0, wingY + 0.06, rootChord * 0.48);
    const leftTipPt = new THREE.Vector3(-halfSpan, wingY + 0.16, -rootChord * 0.52 + sweepBack);
    const rightTipPt = new THREE.Vector3(halfSpan, wingY + 0.16, -rootChord * 0.52 + sweepBack);
    const apexPt = new THREE.Vector3(0, wingY + 0.05, -0.22);
    const kingpostTop = new THREE.Vector3(0, wingY + 0.88, -0.18);
    const barLeft = new THREE.Vector3(-0.62, -0.22, -0.52);
    const barRight = new THREE.Vector3(0.62, -0.22, -0.52);
    const leftMidSpar = new THREE.Vector3(-halfSpan * 0.56, wingY + 0.11, -rootChord * 0.52 + sweepBack * 0.56);
    const rightMidSpar = new THREE.Vector3(halfSpan * 0.56, wingY + 0.11, -rootChord * 0.52 + sweepBack * 0.56);

    // Aluminum structure: Leading edge spars, keel, crossbar, kingpost, A-frame control bar
    const tubes: Array<[THREE.Vector3, THREE.Vector3, number, THREE.Material]> = [
      [nosePt, leftTipPt, 0.032, darkFrameMat],
      [nosePt, rightTipPt, 0.032, darkFrameMat],
      [nosePt, tailPt, 0.028, aluMat],
      [leftMidSpar, rightMidSpar, 0.026, aluMat],
      [apexPt, kingpostTop, 0.02, aluMat],
      [apexPt, barLeft, 0.022, aluMat],
      [apexPt, barRight, 0.022, aluMat],
      [barLeft, barRight, 0.024, darkFrameMat], // speed base bar
      // Tensioned flying wires
      [kingpostTop, nosePt, 0.0055, wireMat],
      [kingpostTop, tailPt, 0.0055, wireMat],
      [kingpostTop, leftMidSpar, 0.0055, wireMat],
      [kingpostTop, rightMidSpar, 0.0055, wireMat],
      [barLeft, nosePt, 0.0055, wireMat],
      [barRight, nosePt, 0.0055, wireMat],
      [barLeft, leftMidSpar, 0.0055, wireMat],
      [barRight, rightMidSpar, 0.0055, wireMat],
      [barLeft, tailPt, 0.0055, wireMat],
      [barRight, tailPt, 0.0055, wireMat],
    ];
    for (const [a, b, r, m] of tubes) {
      const t = makeTubeBetween(a, b, r, m, r < 0.01 ? 5 : 8);
      track(t.geometry);
      t.castShadow = r >= 0.015;
      this.root.add(t);
    }

    // Streamlined nose cone fairing
    const noseCone = new THREE.Mesh(track(new THREE.ConeGeometry(0.09, 0.34, 10).rotateX(-Math.PI * 0.5)), helmetMat);
    noseCone.position.copy(nosePt).add(new THREE.Vector3(0, 0, -0.06));
    noseCone.castShadow = true;
    this.root.add(noseCone);

    // Wingtip anchors for vortex trails
    this.leftTipAnchor.position.copy(leftTipPt).add(new THREE.Vector3(0, 0.02, 0.45));
    this.rightTipAnchor.position.copy(rightTipPt).add(new THREE.Vector3(0, 0.02, 0.45));
    this.root.add(this.leftTipAnchor, this.rightTipAnchor);

    // 2. Suspended Prone Pilot & Harness Cocoon
    this.pilotGroup.position.set(0, -0.08, 0.08);
    this.root.add(this.pilotGroup);

    // Hang strap connecting keel apex to pilot back
    const strap = makeTubeBetween(
      new THREE.Vector3(0, wingY + 0.08, -0.18),
      new THREE.Vector3(0, 0.16, 0.02),
      0.024,
      harnessMat,
      6
    );
    track(strap.geometry);
    this.pilotGroup.add(strap);

    // Aerodynamic cocoon harness body (prone horizontal capsule oriented along Z)
    const cocoonGeo = track(new THREE.CapsuleGeometry(0.18, 1.05, 8, 12).rotateX(Math.PI * 0.5));
    const cocoon = new THREE.Mesh(cocoonGeo, harnessMat);
    cocoon.position.set(0, -0.02, 0.42);
    cocoon.scale.set(1.06, 0.82, 1.0);
    cocoon.castShadow = true;
    this.pilotGroup.add(cocoon);

    // Leather flight jacket torso / shoulders
    const torsoGeo = track(new THREE.BoxGeometry(0.42, 0.24, 0.46));
    const torso = new THREE.Mesh(torsoGeo, jacketMat);
    torso.position.set(0, 0.02, -0.10);
    torso.castShadow = true;
    this.pilotGroup.add(torso);

    // Twin boots poking slightly from rear of harness
    const bootGeo = track(new THREE.BoxGeometry(0.10, 0.12, 0.22));
    for (const side of [-1, 1]) {
      const boot = new THREE.Mesh(bootGeo, darkFrameMat);
      boot.position.set(side * 0.08, -0.05, 1.08);
      boot.castShadow = true;
      this.pilotGroup.add(boot);
    }

    // Left arm gripping A-frame base bar
    const leftArm = makeTubeBetween(
      new THREE.Vector3(-0.20, 0.0, -0.26),
      new THREE.Vector3(-0.34, -0.14, -0.60),
      0.048,
      jacketMat,
      8
    );
    track(leftArm.geometry);
    leftArm.castShadow = true;
    this.pilotGroup.add(leftArm);

    const leftGlove = new THREE.Mesh(track(new THREE.SphereGeometry(0.055, 8, 8)), darkFrameMat);
    leftGlove.position.set(-0.34, -0.14, -0.60);
    this.pilotGroup.add(leftGlove);

    // Right arm + Desert Pistol pivot (can aim freely in flight!)
    this.pistolArmPivot.position.set(0.22, -0.01, -0.26);
    this.pilotGroup.add(this.pistolArmPivot);

    const rightArm = makeTubeBetween(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.12, -0.11, -0.34),
      0.048,
      jacketMat,
      8
    );
    track(rightArm.geometry);
    rightArm.castShadow = true;
    this.pistolArmPivot.add(rightArm);

    // Frontier revolver / Desert Pistol
    this.pistolGroup.position.set(0.13, -0.11, -0.36);
    this.pistolArmPivot.add(this.pistolGroup);

    const barrel = new THREE.Mesh(track(new THREE.BoxGeometry(0.036, 0.052, 0.28)), gunSteelMat);
    barrel.position.set(0, 0.03, -0.12);
    const cylinder = new THREE.Mesh(track(new THREE.CylinderGeometry(0.032, 0.032, 0.09, 8).rotateX(Math.PI * 0.5)), gunSteelMat);
    cylinder.position.set(0, 0.02, -0.01);
    const grip = new THREE.Mesh(track(new THREE.BoxGeometry(0.034, 0.11, 0.05)), gunGripMat);
    grip.position.set(0, -0.04, 0.04);
    grip.rotation.x = 0.25;
    this.pistolGroup.add(barrel, cylinder, grip);

    this.muzzleAnchor.position.set(0, 0.03, -0.28);
    this.pistolGroup.add(this.muzzleAnchor);

    // Pilot Helmet + Goggles (hidden cleanly in 1st-person cockpit view)
    this.riderHeadGroup.position.set(0, 0.10, -0.42);
    this.pilotGroup.add(this.riderHeadGroup);

    const helmet = new THREE.Mesh(track(new THREE.SphereGeometry(0.155, 14, 12)), helmetMat);
    helmet.scale.set(0.95, 1.0, 1.12);
    helmet.castShadow = true;
    const peak = new THREE.Mesh(track(new THREE.BoxGeometry(0.20, 0.025, 0.15)), darkFrameMat);
    peak.position.set(0, 0.11, -0.14);
    peak.rotation.x = -0.18;
    const visor = new THREE.Mesh(track(new THREE.BoxGeometry(0.23, 0.09, 0.11)), visorMat);
    visor.position.set(0, 0.02, -0.13);
    this.riderHeadGroup.add(helmet, peak, visor);

    // Twin wind-whipped red desert bandana streamers behind collar
    const streamerGeo = track(new THREE.PlaneGeometry(0.075, 0.62, 1, 5));
    streamerGeo.rotateX(Math.PI * 0.5);
    streamerGeo.translate(0, 0, 0.31);
    this.leftStreamer = new THREE.Mesh(streamerGeo, bandanaMat);
    this.leftStreamer.position.set(-0.07, 0.12, -0.22);
    this.rightStreamer = new THREE.Mesh(streamerGeo, bandanaMat);
    this.rightStreamer.position.set(0.07, 0.12, -0.22);
    this.pilotGroup.add(this.leftStreamer, this.rightStreamer);

    // Cockpit 1st-person camera anchor (right at pilot eyes looking forward past A-frame & under leading edge)
    this.cockpitAnchor.position.set(0, 0.14, -0.52);
    this.pilotGroup.add(this.cockpitAnchor);

    // Wingtip vortex ribbons sit in world space inside trailGroup
    this.trailGroup.add(this.leftTrail.mesh, this.rightTrail.mesh);
  }

  bindMacroLighting(uniforms: CanyonShaderUniforms): void {
    for (const m of this.macroMaterials) {
      applyDynamicMacroShadowProbe(m, uniforms);
    }
  }

  setFirstPersonView(isFirst: boolean): void {
    this.riderHeadGroup.visible = !isFirst;
  }

  triggerRecoil(): void {
    this.recoilOffset = 1.0;
  }

  getMuzzleWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    return this.muzzleAnchor.getWorldPosition(out);
  }

  getCockpitCameraPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    this.root.updateMatrixWorld(true);
    this.cockpitAnchor.getWorldPosition(outPos);
    this.root.getWorldQuaternion(outQuat);
  }

  resetTrails(): void {
    this.root.updateMatrixWorld(true);
    this.leftTipAnchor.getWorldPosition(this.tmpTipL);
    this.rightTipAnchor.getWorldPosition(this.tmpTipR);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.root.quaternion).normalize();
    this.leftTrail.reset(this.tmpTipL, this.tmpRight);
    this.rightTrail.reset(this.tmpTipR, this.tmpRight);
  }

  updateVisuals(
    dt: number,
    speed: number,
    rollInput: number,
    pitchInput: number,
    gLoad: number,
    inThermal: boolean,
    boosting: boolean,
    proximity: number,
    aimWorldPoint?: THREE.Vector3
  ): void {
    this.flutterTime += dt * (4.0 + speed * 0.42);
    this.recoilOffset = Math.max(0, this.recoilOffset - dt * 7.5);

    // Weight-shift pilot harness smoothly against A-frame bar (authentic hang-glider control!)
    const targetShiftX = THREE.MathUtils.clamp(rollInput * 0.24, -0.26, 0.26);
    const targetShiftZ = THREE.MathUtils.clamp(pitchInput * 0.18, -0.20, 0.20);
    const shiftRate = 1 - Math.exp(-8.5 * dt);
    this.smoothPilotShiftX += (targetShiftX - this.smoothPilotShiftX) * shiftRate;
    this.smoothPilotShiftZ += (targetShiftZ - this.smoothPilotShiftZ) * shiftRate;
    this.pilotGroup.position.x = this.smoothPilotShiftX;
    this.pilotGroup.position.z = 0.08 + this.smoothPilotShiftZ;
    this.pilotGroup.rotation.z = -this.smoothPilotShiftX * 0.45;

    // Animate dynamic delta wing sail billow, aero-flex under G-load / thermal lift, and trailing-edge flutter
    const posAttr = this.wingGeo.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const base = this.wingBasePos;
    const spanU = this.wingSpanU;
    const chordV = this.wingChordV;
    const flexAmt = THREE.MathUtils.clamp((gLoad - 1.0) * 0.14 + (inThermal ? 0.16 : 0) + (boosting ? 0.08 : 0), -0.08, 0.34);
    const flutterAmp = Math.min(0.065, 0.012 + (speed / 55) * 0.048);

    for (let i = 0; i < spanU.length; i++) {
      const s = spanU[i];
      const v = chordV[i];
      const tipFlex = s * s * flexAmt;
      const trailFlutter = Math.sin(this.flutterTime * 2.1 + s * 7.5 + v * 3.0) * flutterAmp * v * v * (0.25 + s * 0.75);
      arr[i * 3 + 1] = base[i * 3 + 1] + tipFlex + trailFlutter;
    }
    posAttr.needsUpdate = true;

    // Bandana streamers whip in the canyon slipstream
    const streamWave = Math.sin(this.flutterTime * 3.2) * 0.18;
    const streamLift = Math.min(0.32, speed * 0.008);
    this.leftStreamer.rotation.x = streamLift + streamWave * 0.45;
    this.leftStreamer.rotation.y = streamWave * 0.7;
    this.rightStreamer.rotation.x = streamLift - streamWave * 0.45;
    this.rightStreamer.rotation.y = -streamWave * 0.7;

    // Pistol aim + recoil
    this.pistolGroup.position.z = -0.36 + this.recoilOffset * 0.09;
    this.pistolGroup.rotation.x = this.recoilOffset * 0.38;
    if (aimWorldPoint && aimWorldPoint.lengthSq() > 0.01) {
      this.root.updateMatrixWorld(true);
      this.tmpInvMat.copy(this.pilotGroup.matrixWorld).invert();
      this.tmpAimLocal.copy(aimWorldPoint).applyMatrix4(this.tmpInvMat).sub(this.pistolArmPivot.position);
      const yaw = THREE.MathUtils.clamp(Math.atan2(-this.tmpAimLocal.x, -this.tmpAimLocal.z), -0.9, 0.9);
      const horiz = Math.max(0.1, Math.hypot(this.tmpAimLocal.x, this.tmpAimLocal.z));
      const pitch = THREE.MathUtils.clamp(Math.atan2(this.tmpAimLocal.y, horiz), -0.75, 0.65);
      this.pistolArmPivot.rotation.y += (yaw - this.pistolArmPivot.rotation.y) * Math.min(1, dt * 16);
      this.pistolArmPivot.rotation.x += (pitch - this.pistolArmPivot.rotation.x) * Math.min(1, dt * 16);
    }

    // Update world-space wingtip vortex ribbons
    this.root.updateMatrixWorld(true);
    this.leftTipAnchor.getWorldPosition(this.tmpTipL);
    this.rightTipAnchor.getWorldPosition(this.tmpTipR);
    this.root.getWorldQuaternion(this.tmpQuat);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat).normalize();
    const trailIntensity =
      THREE.MathUtils.smoothstep(speed, 22, 46) * 0.55 +
      Math.abs(rollInput) * 0.25 +
      (inThermal ? 0.35 : 0) +
      (boosting ? 0.5 : 0) +
      proximity * 0.45;
    this.leftTrail.update(dt, this.tmpTipL, this.tmpRight, trailIntensity);
    this.rightTrail.update(dt, this.tmpTipR, this.tmpRight, trailIntensity);
  }

  dispose(): void {
    this.leftTrail.dispose();
    this.rightTrail.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
