import * as THREE from 'three';
import type { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import {
  applyDynamicMacroShadowProbe,
  applyEntityCavityAO,
  bakeCavityOcclusionAttribute,
  createBrushedSteelPBR,
  createEntitySurfaceMaterial,
  createFabricWeavePBR,
  createKnobbyTirePBR,
  createLeatherPBR,
  createMotoGraphicsTexture,
  createNumberPlateTexture,
  createWalnutGripPBR,
  GeometryPartSpec,
  mergeTransformedGeometries,
} from './EntityMaterials';

export type RiderStuntPose = 'none' | 'nacnac' | 'superman';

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
 * Builds a sleek, curved motocross fender mesh along a spline curve with lateral crown arch
 * so front & rear fenders look like authentic molded rally plastics instead of flat boxes.
 */
function createCurvedFenderGeometry(
  length: number,
  widthStart: number,
  widthEnd: number,
  archDrop: number,
  thickness = 0.022
): THREE.BufferGeometry {
  const segsZ = 10;
  const segsX = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iz = 0; iz <= segsZ; iz++) {
    const v = iz / segsZ; // 0 = base, 1 = tip
    const z = -v * length;
    const halfW = (widthStart + (widthEnd - widthStart) * v) * 0.5;
    const curveY = -Math.pow(v, 1.85) * archDrop;
    for (let ix = 0; ix <= segsX; ix++) {
      const u = ix / segsX;
      const nx = (u - 0.5) * 2.0; // -1..1
      const x = nx * halfW;
      const crownY = (1.0 - nx * nx) * 0.024;
      positions.push(x, curveY + crownY, z);
      uvs.push(u, v);
    }
  }
  const stride = segsX + 1;
  const topCount = (segsZ + 1) * stride;
  for (let iz = 0; iz <= segsZ; iz++) {
    const v = iz / segsZ;
    const z = -v * length;
    const halfW = (widthStart + (widthEnd - widthStart) * v) * 0.5;
    const curveY = -Math.pow(v, 1.85) * archDrop;
    for (let ix = 0; ix <= segsX; ix++) {
      const u = ix / segsX;
      const nx = (u - 0.5) * 2.0;
      const x = nx * halfW;
      const crownY = (1.0 - nx * nx) * 0.024;
      positions.push(x, curveY + crownY - thickness, z);
      uvs.push(u, v);
    }
  }

  // Top surface
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  // Bottom surface
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = topCount + iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  // Side edges
  for (let iz = 0; iz < segsZ; iz++) {
    const lt0 = iz * stride;
    const lt1 = (iz + 1) * stride;
    const lb0 = topCount + lt0;
    const lb1 = topCount + lt1;
    indices.push(lt0, lt1, lb0, lt1, lb1, lb0);

    const rt0 = iz * stride + segsX;
    const rt1 = (iz + 1) * stride + segsX;
    const rb0 = topCount + rt0;
    const rb1 = topCount + rt1;
    indices.push(rt0, rb0, rt1, rt1, rb0, rb1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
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

/**
 * Anatomical contoured motocross boot shin & calf guard geometry (tapered ankle flex zone + flared calf cuff).
 */
function createContouredBootShinGeometry(): THREE.BufferGeometry {
  const profile = [
    new THREE.Vector2(0.044, -0.15),
    new THREE.Vector2(0.050, -0.10),
    new THREE.Vector2(0.047, -0.05), // narrow ankle flex bellows
    new THREE.Vector2(0.060, 0.03),
    new THREE.Vector2(0.068, 0.11), // armored calf flare
    new THREE.Vector2(0.065, 0.15),
    new THREE.Vector2(0.052, 0.16),
  ];
  const geo = new THREE.LatheGeometry(profile, 12);
  geo.computeVertexNormals();
  return geo;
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
  private wheelAngle = 0;
  private nacBlend = 0;
  private superBlend = 0;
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

  private chestMesh!: THREE.Mesh;
  private packGroup!: THREE.Group;
  private bandanaMesh!: THREE.Mesh;
  private pelvisMesh!: THREE.Mesh;
  private beltGroup!: THREE.Group;

  // Materials, textures & geometries for cleanup
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly textures: THREE.Texture[] = [];
  private macroLightingBound = false;

  constructor() {
    this.buildBike();
    this.buildRider();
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
    const motoPbr = createMotoGraphicsTexture();
    const knobby = createKnobbyTirePBR();
    const steelPbr = createBrushedSteelPBR('#9ba2ad');
    const plateTex = this.addTex(createNumberPlateTexture('42'));
    const shadowTex = this.addTex(createContactShadowTexture());
    [motoPbr, knobby, steelPbr].forEach((p) => {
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
          normalScale: new THREE.Vector2(0.55, 0.55),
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
        color: 0xdf541c,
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
        normalMap: steelPbr.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughness: 0.50,
        metalness: 0.32,
        envMapIntensity: 0.45,
      })
    );
    const brushedAlum = this.addMat(
      new THREE.MeshStandardMaterial({
        map: steelPbr.map,
        normalMap: steelPbr.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: steelPbr.roughnessMap,
        color: 0xc8ced6,
        roughness: 0.50,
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
        map: steelPbr.map,
        normalMap: steelPbr.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        color: 0xa88a6e,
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
    applyEntityCavityAO(frameDark, 'bike-frame');
    applyEntityCavityAO(brushedAlum, 'bike-alum');
    applyEntityCavityAO(darkRimMat, 'bike-rim');
    applyEntityCavityAO(lugRubber, 'bike-lugs');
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
    this.contactShadow.userData.skipGtao = true;
    this.root.add(this.contactShadow);

    // --- 1. TUBULAR STEEL TRELLIS FRAME & SUBFRAME (batched into 2 draw calls instead of 10!) ---
    const frameParts: GeometryPartSpec[] = [];
    const subframeParts: GeometryPartSpec[] = [];
    const tempUnitGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const upVec = new THREE.Vector3(0, 1, 0);

    const pushTubePart = (list: GeometryPartSpec[], a: THREE.Vector3, b: THREE.Vector3, r: number) => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length();
      const cyl = new THREE.CylinderGeometry(r, r, len, 8);
      tempUnitGeos.push(cyl);
      dummy.position.copy(a).add(b).multiplyScalar(0.5);
      dummy.quaternion.setFromUnitVectors(upVec, dir.normalize());
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      list.push({ geo: cyl, matrix: dummy.matrix.clone() });
    };

    for (const side of [-1, 1]) {
      pushTubePart(frameParts, new THREE.Vector3(side * 0.08, 0.90, -0.44), new THREE.Vector3(side * 0.11, 0.45, 0.14), 0.022);
      pushTubePart(frameParts, new THREE.Vector3(side * 0.07, 0.80, -0.42), new THREE.Vector3(side * 0.09, 0.34, -0.24), 0.019);
      pushTubePart(frameParts, new THREE.Vector3(side * 0.09, 0.34, -0.24), new THREE.Vector3(side * 0.10, 0.35, 0.14), 0.019);
      pushTubePart(subframeParts, new THREE.Vector3(side * 0.10, 0.74, 0.08), new THREE.Vector3(side * 0.09, 0.87, 0.68), 0.016);
      pushTubePart(subframeParts, new THREE.Vector3(side * 0.11, 0.48, 0.14), new THREE.Vector3(side * 0.09, 0.84, 0.58), 0.014);
    }
    const trellisMesh = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(frameParts))),
      frameDark
    );
    trellisMesh.castShadow = true;
    const subframeMesh = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(subframeParts))),
      brushedAlum
    );
    subframeMesh.castShadow = true;
    this.chassisGroup.add(trellisMesh, subframeMesh);

    // --- 2. FINNED 450cc ENGINE BLOCK, CLUTCH COVER, RADIATOR & SKID PLATE ---
    const crankcase = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(new THREE.CylinderGeometry(0.145, 0.155, 0.30, 14))),
      brushedAlum
    );
    crankcase.rotation.z = Math.PI * 0.5;
    crankcase.position.set(0, 0.47, -0.04);
    crankcase.castShadow = true;

    const clutchCover = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(new THREE.CylinderGeometry(0.11, 0.11, 0.33, 14))),
      frameDark
    );
    clutchCover.rotation.z = Math.PI * 0.5;
    clutchCover.position.set(0, 0.45, -0.02);

    const cylCore = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(new THREE.CylinderGeometry(0.095, 0.105, 0.25, 12))),
      brushedAlum
    );
    cylCore.position.set(0, 0.63, -0.10);
    cylCore.rotation.x = 0.22;
    cylCore.castShadow = true;

    // 6 crisp cast-aluminum cooling fins + radiator louver slats merged with baked crevice AO
    const finUnitGeo = new THREE.BoxGeometry(0.24, 0.013, 0.22);
    const louverUnitGeo = new THREE.BoxGeometry(0.27, 0.010, 0.068);
    tempUnitGeos.push(finUnitGeo, louverUnitGeo);
    const finParts: GeometryPartSpec[] = [];
    for (let f = 0; f < 6; f++) {
      dummy.position.set(0, 0.555 + f * 0.032, -0.085 - f * 0.007);
      dummy.rotation.set(0.22, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      finParts.push({ geo: finUnitGeo, matrix: dummy.matrix.clone() });
    }
    for (let lv = 0; lv < 5; lv++) {
      dummy.position.set(0, 0.655 + lv * 0.042, -0.328 - lv * 0.012);
      dummy.rotation.set(0.55, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      finParts.push({ geo: louverUnitGeo, matrix: dummy.matrix.clone() });
    }
    this.chassisGroup.add(
      new THREE.Mesh(
        this.addGeo(
          bakeCavityOcclusionAttribute(mergeTransformedGeometries(finParts), {
            creviceStrength: 0.48,
            undersideStrength: 0.34,
          })
        ),
        brushedAlum
      )
    );

    const valveCover = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.21, 0.065, 0.21)), frameDark);
    valveCover.position.set(0, 0.76, -0.13);
    valveCover.rotation.x = 0.22;

    // Aluminum radiator core tucked behind shrouds
    const radiator = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.29, 0.24, 0.06)), brushedAlum);
    radiator.position.set(0, 0.74, -0.34);
    radiator.rotation.x = 0.28;

    // Curved contoured aluminum bash plate
    const bashGeo = this.addGeo(createCurvedFenderGeometry(0.50, 0.24, 0.20, -0.14, 0.022));
    const bashPlate = new THREE.Mesh(bashGeo, brushedAlum);
    bashPlate.position.set(0, 0.31, 0.16);
    bashPlate.castShadow = true;

    // --- 3. SCULPTED FUEL TANK, TWIN RADIATOR SHROUDS, GRIPPER SEAT & CURVED REAR FENDER ---
    const fuelTank = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.145, 0.30, 8, 14)), plasticOrange);
    fuelTank.rotation.x = Math.PI * 0.5 + 0.28;
    fuelTank.scale.set(1.18, 1.0, 0.86);
    fuelTank.position.set(0, 0.88, -0.25);
    fuelTank.castShadow = true;

    const fuelCap = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.036, 0.040, 0.035, 10)), frameDark);
    fuelCap.position.set(0, 1.01, -0.28);

    // Sculpted extruded winged radiator shrouds (angled airfoil silhouette)
    const shroudShape = new THREE.Shape();
    shroudShape.moveTo(0, 0);
    shroudShape.lineTo(0.46, 0.08);
    shroudShape.lineTo(0.40, 0.27);
    shroudShape.lineTo(0.08, 0.25);
    shroudShape.lineTo(-0.04, 0.10);
    shroudShape.closePath();
    const shroudGeo = this.addGeo(
      new THREE.ExtrudeGeometry(shroudShape, { depth: 0.028, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2 })
    );
    for (const side of [-1, 1]) {
      const shroud = new THREE.Mesh(shroudGeo, plasticOrange);
      shroud.position.set(side * 0.175, 0.65, -0.11);
      shroud.rotation.set(0.0, side > 0 ? Math.PI * 0.5 + 0.16 : Math.PI * 0.5 - 0.16, -side * 0.12);
      shroud.castShadow = true;
      this.chassisGroup.add(shroud);
    }

    // Ribbed motocross gripper seat
    const seat = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.108, 0.54, 6, 12)), seatVinyl);
    seat.rotation.x = Math.PI * 0.5 - 0.10;
    seat.scale.set(1.08, 1.0, 0.66);
    seat.position.set(0, 0.875, 0.24);
    seat.castShadow = true;

    const seatRibUnitGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.20, 6);
    seatRibUnitGeo.rotateZ(Math.PI * 0.5);
    tempUnitGeos.push(seatRibUnitGeo);
    const seatRibParts: GeometryPartSpec[] = [];
    for (let r = 0; r < 5; r++) {
      dummy.position.set(0, 0.935 - r * 0.008, 0.06 + r * 0.085);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      seatRibParts.push({ geo: seatRibUnitGeo, matrix: dummy.matrix.clone() });
    }
    this.chassisGroup.add(new THREE.Mesh(this.addGeo(mergeTransformedGeometries(seatRibParts)), plasticAccent));
    for (const g of tempUnitGeos) g.dispose();

    // Sculpted sweeping motocross rear tail fender + LED brake strip
    const rearFenderGeo = this.addGeo(createCurvedFenderGeometry(0.68, 0.24, 0.12, -0.14, 0.022));
    const rearFender = new THREE.Mesh(rearFenderGeo, plasticOrange);
    rearFender.rotation.y = Math.PI;
    rearFender.position.set(0, 0.85, 0.44);
    rearFender.castShadow = true;

    const tailLight = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.11, 0.036, 0.045)), this.tailLightMat);
    tailLight.position.set(0, 0.91, 1.04);

    // Contoured side number plates with #42 race graphics
    const sidePlateGeo = this.addGeo(new THREE.BoxGeometry(0.036, 0.19, 0.42));
    for (const side of [-1, 1]) {
      const sp = new THREE.Mesh(sidePlateGeo, numberPlateMat);
      sp.position.set(side * 0.148, 0.78, 0.46);
      sp.rotation.set(0.16, -side * 0.07, side * 0.12);
      sp.castShadow = true;
      this.chassisGroup.add(sp);
    }

    // --- 4. S-CURVED SWEPT TITANIUM EXHAUST HEADER + OVAL MUFFLER + CARBON TIP ---
    const exhaustCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.04, 0.65, -0.22),
      new THREE.Vector3(0.17, 0.62, -0.22),
      new THREE.Vector3(0.19, 0.50, -0.06),
      new THREE.Vector3(0.17, 0.56, 0.18),
      new THREE.Vector3(0.185, 0.68, 0.36),
    ]);
    const exhaustHeader = new THREE.Mesh(
      this.addGeo(new THREE.TubeGeometry(exhaustCurve, 20, 0.024, 8, false)),
      titaniumHeat
    );
    exhaustHeader.castShadow = true;

    const muffler = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.058, 0.048, 0.50, 12)), brushedAlum);
    muffler.scale.set(0.82, 1.0, 1.15);
    muffler.rotation.x = Math.PI * 0.5 - 0.24;
    muffler.position.set(0.185, 0.76, 0.58);
    muffler.castShadow = true;

    const mufflerTip = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.030, 0.048, 0.10, 10)), carbonMat);
    mufflerTip.rotation.x = Math.PI * 0.5 - 0.24;
    mufflerTip.position.set(0.185, 0.83, 0.85);

    this.exhaustAnchor.position.set(0.185, 0.84, 0.90);
    this.chassisGroup.add(this.exhaustAnchor);

    // --- 5. HELICAL GOLD MONO-SHOCK COIL SPRING + FOOTPEGS ---
    const shockShaft = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.38, 8)), chromeMetal);
    shockShaft.position.set(0, 0.61, 0.22);
    shockShaft.rotation.x = 0.44;

    const shockCoil = new THREE.Mesh(this.addGeo(createHelicalSpringGeometry(0.038, 0.0085, 0.26, 7)), goldAnodized);
    shockCoil.position.set(0, 0.61, 0.22);
    shockCoil.rotation.x = 0.44;
    shockCoil.castShadow = true;

    // Serrated metal motocross footpegs + rear brake pedal
    const pegBar = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.54, 8)), frameDark);
    pegBar.rotation.z = Math.PI * 0.5;
    pegBar.position.set(0, 0.36, 0.10);
    const pegPadGeo = this.addGeo(new THREE.BoxGeometry(0.09, 0.024, 0.055));
    for (const side of [-1, 1]) {
      const pegPad = new THREE.Mesh(pegPadGeo, brushedAlum);
      pegPad.position.set(side * 0.25, 0.36, 0.10);
      this.chassisGroup.add(pegPad);
    }

    this.chassisGroup.add(
      crankcase,
      clutchCover,
      cylCore,
      valveCover,
      radiator,
      bashPlate,
      fuelTank,
      fuelCap,
      seat,
      rearFender,
      tailLight,
      exhaustHeader,
      muffler,
      mufflerTip,
      shockShaft,
      shockCoil,
      pegBar
    );

    // --- 6. STEERING ASSEMBLY (USD GOLD FORKS, TRIPLE CLAMPS, LEVERS, LED POD & CURVED BEAK FENDER) ---
    this.steeringGroup.position.set(0, 0.94, -0.48);
    this.steeringGroup.rotation.x = 0.38;
    this.chassisGroup.add(this.steeringGroup);

    const forkUpperGeo = this.addGeo(new THREE.CylinderGeometry(0.031, 0.029, 0.56, 12));
    for (const side of [-1, 1]) {
      const forkU = new THREE.Mesh(forkUpperGeo, goldAnodized);
      forkU.position.set(side * 0.125, -0.18, 0);
      forkU.castShadow = true;
      this.steeringGroup.add(forkU);
    }

    // Billet upper & lower triple clamps
    const clampGeo = this.addGeo(new THREE.BoxGeometry(0.31, 0.042, 0.10));
    const clampTop = new THREE.Mesh(clampGeo, brushedAlum);
    clampTop.position.set(0, 0.06, 0);
    const clampBot = new THREE.Mesh(clampGeo, brushedAlum);
    clampBot.position.set(0, -0.12, 0);

    // Front #42 rally plate + recessed LED enduro headlamp + rally dash pod (visible in Helmet Cam!)
    const frontPlate = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.25, 0.055)), numberPlateMat);
    frontPlate.position.set(0, 0.04, -0.072);
    frontPlate.castShadow = true;

    const headLampBezel = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.14, 0.08, 0.04)), carbonMat);
    headLampBezel.position.set(0, 0.09, -0.096);
    const headLampLens = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.115, 0.055, 0.02)), headLightMat);
    headLampLens.position.set(0, 0.09, -0.112);

    const dashPod = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.11, 0.055, 0.045)), carbonMat);
    dashPod.position.set(0, 0.17, -0.045);
    dashPod.rotation.x = -0.5;

    // Sweeping arched high motocross front fender
    const frontFenderGeo = this.addGeo(createCurvedFenderGeometry(0.58, 0.19, 0.12, 0.11, 0.022));
    const frontFender = new THREE.Mesh(frontFenderGeo, plasticOrange);
    frontFender.position.set(0, -0.13, 0.02);
    frontFender.rotation.x = 0.08;
    frontFender.castShadow = true;

    // Tapered Pro-Taper handlebars + risers + crossbar pad + ribbed grips + brake/clutch levers + barkbusters
    const barCenter = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.017, 0.017, 0.80, 10)), brushedAlum);
    barCenter.rotation.z = Math.PI * 0.5;
    barCenter.position.set(0, 0.165, 0.02);

    const riserGeo = this.addGeo(new THREE.CylinderGeometry(0.018, 0.020, 0.09, 8));
    for (const side of [-1, 1]) {
      const riser = new THREE.Mesh(riserGeo, brushedAlum);
      riser.position.set(side * 0.055, 0.115, 0.01);
      this.steeringGroup.add(riser);
    }

    const gripGeo = this.addGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.15, 10));
    const leverGeo = this.addGeo(new THREE.BoxGeometry(0.11, 0.014, 0.020));
    // Sleek horizontal wraparound motocross barkbuster handguards shielding the rider's knuckles in front of the grips
    const guardShieldGeo = this.addGeo(new THREE.BoxGeometry(0.155, 0.056, 0.014));
    const guardWingGeo = this.addGeo(new THREE.BoxGeometry(0.016, 0.046, 0.078));
    for (const side of [-1, 1]) {
      const grip = new THREE.Mesh(gripGeo, seatVinyl);
      grip.rotation.z = Math.PI * 0.5;
      grip.position.set(side * 0.34, 0.165, 0.02);

      const lever = new THREE.Mesh(leverGeo, brushedAlum);
      lever.position.set(side * 0.27, 0.160, -0.025);
      lever.rotation.y = side * 0.18;

      const guardGroup = new THREE.Group();
      guardGroup.position.set(side * 0.34, 0.166, -0.054);
      guardGroup.rotation.y = -side * 0.16;
      const shield = new THREE.Mesh(guardShieldGeo, plasticAccent);
      shield.castShadow = true;
      const outerWing = new THREE.Mesh(guardWingGeo, plasticAccent);
      outerWing.position.set(side * 0.078, 0, 0.034);
      outerWing.rotation.y = side * 0.25;
      guardGroup.add(shield, outerWing);

      this.steeringGroup.add(grip, lever, guardGroup);
    }

    const pad = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.030, 0.030, 0.22, 10)), plasticAccent);
    pad.rotation.z = Math.PI * 0.5;
    pad.position.set(0, 0.165, 0.02);

    // Exact left handlebar grip target for 2-bone IK so rider's gloved left hand stays locked squarely onto the rubber grip
    this.leftGripAnchor.position.set(-0.325, 0.166, 0.02);

    this.steeringGroup.add(
      clampTop,
      clampBot,
      frontPlate,
      headLampBezel,
      headLampLens,
      dashPod,
      frontFender,
      barCenter,
      pad,
      this.leftGripAnchor
    );

    // --- 7. FRONT FORK LOWERS + FORK GUARDS + FRONT WHEEL ---
    this.frontForkLower.position.set(0, -0.58, 0);
    this.steeringGroup.add(this.frontForkLower);

    const forkLowerGeo = this.addGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.42, 10));
    const forkGuardGeo = this.addGeo(new THREE.BoxGeometry(0.048, 0.26, 0.062));
    const dustSealGeo = this.addGeo(new THREE.TorusGeometry(0.027, 0.007, 6, 12));
    dustSealGeo.rotateX(Math.PI * 0.5);
    for (const side of [-1, 1]) {
      const forkL = new THREE.Mesh(forkLowerGeo, chromeMetal);
      forkL.position.set(side * 0.125, 0.12, 0);
      const forkGuard = new THREE.Mesh(forkGuardGeo, creamPlastic);
      forkGuard.position.set(side * 0.128, 0.08, -0.032);
      const seal = new THREE.Mesh(dustSealGeo, frameDark);
      seal.position.set(side * 0.125, 0.30, 0);
      this.frontForkLower.add(forkL, forkGuard, seal);
    }

    // Front brake caliper (gold anodized)
    const frontCaliper = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.045, 0.085, 0.075)), goldAnodized);
    frontCaliper.position.set(-0.075, 0.05, 0.10);
    this.frontForkLower.add(frontCaliper);

    this.buildWheel(
      this.frontWheel,
      0.34,
      0.09,
      false,
      tireRubber,
      lugRubber,
      darkRimMat,
      goldAnodized,
      chromeMetal,
      brushedAlum
    );
    this.frontWheel.position.set(0, -0.05, 0);
    this.frontForkLower.add(this.frontWheel);

    // --- 8. CAST-ALUMINUM REAR SWINGARM + DRIVE CHAIN + REAR WHEEL ---
    this.rearSwingarm.position.set(0, 0.44, 0.14);
    this.chassisGroup.add(this.rearSwingarm);

    const swingBeamGeo = this.addGeo(new THREE.BoxGeometry(0.048, 0.082, 0.64));
    for (const side of [-1, 1]) {
      const sw = new THREE.Mesh(swingBeamGeo, brushedAlum);
      sw.position.set(side * 0.132, -0.04, 0.30);
      sw.castShadow = true;
      this.rearSwingarm.add(sw);
    }

    // Upper & lower drive chain runs on left side of swingarm
    const chainRunGeo = this.addGeo(new THREE.BoxGeometry(0.016, 0.018, 0.62));
    const chainTop = new THREE.Mesh(chainRunGeo, frameDark);
    chainTop.position.set(-0.105, 0.025, 0.30);
    chainTop.rotation.x = -0.08;
    const chainBot = new THREE.Mesh(chainRunGeo, frameDark);
    chainBot.position.set(-0.105, -0.105, 0.30);
    chainBot.rotation.x = 0.08;
    const rearCaliper = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.045, 0.075, 0.075)), goldAnodized);
    rearCaliper.position.set(0.085, 0.04, 0.53);
    const chainGuide = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.038, 0.075, 0.11)), frameDark);
    chainGuide.position.set(-0.105, -0.145, 0.50);
    this.rearSwingarm.add(chainTop, chainBot, rearCaliper, chainGuide);

    this.buildWheel(
      this.rearWheel,
      0.33,
      0.125,
      true,
      tireRubber,
      lugRubber,
      darkRimMat,
      goldAnodized,
      chromeMetal,
      brushedAlum
    );
    this.rearWheel.position.set(0, -0.06, 0.60);
    this.rearSwingarm.add(this.rearWheel);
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
    const tireR = radius - width * 0.44;
    const tubeR = width * 0.46;
    const tire = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(tireR, tubeR, 14, 28)),
      tireMat
    );
    tire.rotation.y = Math.PI * 0.5;
    tire.castShadow = true;

    // 18 staggered center MX paddle lugs + 18 canted side-bite shoulder knobs merged into 1 single draw call per wheel!
    const centerLugUnit = new THREE.BoxGeometry(width * 0.44, 0.024, 0.036);
    const sideLugUnit = new THREE.BoxGeometry(width * 0.22, 0.022, 0.030);
    const lugParts: GeometryPartSpec[] = [];
    const lugDummy = new THREE.Object3D();
    const lugCount = 18;
    const lugRingR = radius - 0.007;
    const sideRingR = radius - width * 0.14;
    for (let i = 0; i < lugCount; i++) {
      const ang = (i / lugCount) * Math.PI * 2;
      const latShift = (i % 2 === 0 ? -1 : 1) * width * 0.13;
      lugDummy.position.set(latShift, Math.cos(ang) * lugRingR, Math.sin(ang) * lugRingR);
      lugDummy.rotation.set(ang, 0, 0);
      lugDummy.updateMatrix();
      lugParts.push({ geo: centerLugUnit, matrix: lugDummy.matrix.clone() });

      // Alternating left/right canted shoulder bite knobs
      const sideSign = i % 2 === 0 ? 1 : -1;
      const sideAng = ang + Math.PI / lugCount;
      lugDummy.position.set(
        sideSign * width * 0.40,
        Math.cos(sideAng) * sideRingR,
        Math.sin(sideAng) * sideRingR
      );
      lugDummy.rotation.set(sideAng, 0, -sideSign * 0.42);
      lugDummy.updateMatrix();
      lugParts.push({ geo: sideLugUnit, matrix: lugDummy.matrix.clone() });
    }
    const mergedLugs = new THREE.Mesh(
      this.addGeo(bakeCavityOcclusionAttribute(mergeTransformedGeometries(lugParts), { creviceStrength: 0.34 })),
      lugMat
    );
    mergedLugs.castShadow = true;
    centerLugUnit.dispose();
    sideLugUnit.dispose();
    target.add(mergedLugs);

    // Dark anodized alloy rim
    const rim = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius - width * 0.86, 0.024, 10, 26)),
      rimMat
    );
    rim.rotation.y = Math.PI * 0.5;

    // Gold anodized machined hub
    const hub = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(0.060, 0.060, width * 1.15, 12)),
      hubMat
    );
    hub.rotation.z = Math.PI * 0.5;

    // Scalloped steel brake rotor disc (right on rear, left on front)
    const rotorSide = isRear ? 1 : -1;
    const rotor = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(radius * 0.44, radius * 0.44, 0.010, 16)),
      rotorMat
    );
    rotor.rotation.z = Math.PI * 0.5;
    rotor.position.x = rotorSide * width * 0.48;

    const rotorRing = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius * 0.38, 0.012, 6, 16)),
      rotorMat
    );
    rotorRing.rotation.y = Math.PI * 0.5;
    rotorRing.position.x = rotorSide * width * 0.48;

    // Rear gold drive sprocket on left side
    if (isRear) {
      const sprocket = new THREE.Mesh(
        this.addGeo(new THREE.CylinderGeometry(radius * 0.48, radius * 0.48, 0.012, 16)),
        hubMat
      );
      sprocket.rotation.z = Math.PI * 0.5;
      sprocket.position.x = -width * 0.52;
      target.add(sprocket);
    }

    // 12 crisp crossed steel spokes merged into 1 single draw call per wheel
    const spokeUnit = new THREE.CylinderGeometry(0.0045, 0.0045, (radius - width * 0.86) * 1.94, 5);
    const spokeParts: GeometryPartSpec[] = [];
    const spokeDummy = new THREE.Object3D();
    for (let i = 0; i < 12; i++) {
      spokeDummy.rotation.set((i * Math.PI) / 12, 0, (i % 2 === 0 ? 1 : -1) * 0.14);
      spokeDummy.updateMatrix();
      spokeParts.push({ geo: spokeUnit, matrix: spokeDummy.matrix.clone() });
    }
    const mergedSpokes = new THREE.Mesh(this.addGeo(mergeTransformedGeometries(spokeParts)), spokeMat);
    spokeUnit.dispose();
    target.add(mergedSpokes);

    target.add(tire, rim, hub, rotor, rotorRing);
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
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: leatherPbr.roughnessMap,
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
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: leatherPbr.roughnessMap,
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
          color: 0xffffff,
          roughness: 0.88,
          envMapIntensity: 0.40,
          side: THREE.DoubleSide,
        },
        {
          sheen: 0.26,
          sheenRoughness: 0.82,
          sheenColor: new THREE.Color(0xe2907a),
        }
      )
    );
    const helmetShell = this.addMat(
      createEntitySurfaceMaterial(
        {
          color: 0xeee5d5,
          roughness: 0.38,
          metalness: 0.04,
          envMapIntensity: 0.52,
        },
        {
          clearcoat: 0.22,
          clearcoatRoughness: 0.36,
        }
      )
    );
    const helmetStripe = this.addMat(
      createEntitySurfaceMaterial(
        {
          color: 0xdc501c,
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
          color: 0xe89424,
          emissive: 0x261201,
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
    const gunBluedSteel = this.addMat(
      new THREE.MeshStandardMaterial({
        map: bluedSteel.map,
        normalMap: bluedSteel.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: bluedSteel.roughnessMap,
        color: 0xffffff,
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

    this.riderGroup.position.set(0, 0.92, 0.18);
    this.chassisGroup.add(this.riderGroup);

    // Pelvis + Gunslinger leather belt with brass buckle & right-hip holster
    this.pelvisMesh = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.11, 0.14, 6, 12)), denimPants);
    this.pelvisMesh.rotation.z = Math.PI * 0.5;
    this.pelvisMesh.castShadow = true;

    this.beltGroup = new THREE.Group();
    const beltLoop = new THREE.Mesh(this.addGeo(new THREE.TorusGeometry(0.145, 0.022, 6, 16)), darkLeather);
    beltLoop.rotation.x = Math.PI * 0.5;
    beltLoop.scale.set(1.22, 0.85, 1.0);
    beltLoop.position.set(0, 0.05, 0);
    const beltBuckle = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.075, 0.052, 0.028)), brassMetal);
    beltBuckle.position.set(0, 0.05, -0.135);
    const holster = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.036, 0.024, 0.16, 8)), darkLeather);
    holster.position.set(0.18, -0.02, -0.02);
    holster.rotation.x = 0.28;
    this.beltGroup.add(beltLoop, beltBuckle, holster);
    this.riderGroup.add(this.pelvisMesh, this.beltGroup);

    // --- TORSO, STITCHED LEATHER MOTO JACKET, RUCKSACK + BEDROLL & BANDANA ---
    this.torsoGroup.position.set(0, 0.06, -0.02);
    this.torsoGroup.rotation.x = 0.30;
    this.riderGroup.add(this.torsoGroup);

    this.chestMesh = new THREE.Mesh(
      this.addGeo(new THREE.CapsuleGeometry(0.158, 0.27, 8, 14)),
      jacketLeather
    );
    this.chestMesh.scale.set(1.20, 1.0, 0.78);
    this.chestMesh.position.set(0, 0.25, 0);
    this.chestMesh.castShadow = true;

    // Padded leather shoulder pauldrons tucked snugly onto the jacket shoulders (chestMesh is already at y=0.25, scaleX=1.20!)
    const shoulderPadGeo = this.addGeo(new THREE.SphereGeometry(0.068, 10, 8));
    for (const side of [-1, 1]) {
      const pad = new THREE.Mesh(shoulderPadGeo, darkLeather);
      pad.scale.set(0.88, 0.72, 1.05);
      pad.position.set(side * 0.145, 0.145, -0.01);
      pad.castShadow = true;
      this.chestMesh.add(pad);
    }

    // Rugged desert rucksack + olive canvas bedroll + twin shoulder harness straps + brass buckles
    this.packGroup = new THREE.Group();
    const packBody = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.105, 0.20, 6, 12)), packCanvas);
    packBody.scale.set(1.18, 1.0, 0.64);
    packBody.position.set(0, 0.24, 0.145);
    packBody.castShadow = true;

    const packFlap = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.08, 0.13)), darkLeather);
    packFlap.position.set(0, 0.35, 0.145);
    packFlap.rotation.x = 0.15;

    const bedroll = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.056, 0.056, 0.30, 10)), bedrollCanvas);
    bedroll.rotation.z = Math.PI * 0.5;
    bedroll.position.set(0, 0.42, 0.155);
    bedroll.castShadow = true;

    const strapGeo = this.addGeo(new THREE.BoxGeometry(0.032, 0.28, 0.022));
    const buckleGeo = this.addGeo(new THREE.BoxGeometry(0.036, 0.036, 0.026));
    for (const side of [-1, 1]) {
      const st = new THREE.Mesh(strapGeo, darkLeather);
      st.position.set(side * 0.075, 0.28, 0.205);
      const bk = new THREE.Mesh(buckleGeo, brassMetal);
      bk.position.set(side * 0.075, 0.29, 0.215);
      this.packGroup.add(st, bk);
    }
    this.packGroup.add(packBody, packFlap, bedroll);

    // Woven crimson trail bandana + subdivided 3D wind-rippling tails + split leather trail-jacket coattails
    this.bandanaMesh = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.112, 0.142, 0.11, 12)), scarfCrimson);
    this.bandanaMesh.position.set(0, 0.48, -0.01);

    const scarfClothA = createWindClothGeometry(0.076, 0.105, 0.40, 2, 7, 0.018);
    const scarfClothB = createWindClothGeometry(0.072, 0.098, 0.36, 2, 7, 0.016);
    this.scarfGeoA = this.addGeo(scarfClothA.geo);
    this.scarfGeoB = this.addGeo(scarfClothB.geo);
    this.scarfBasePosA = scarfClothA.basePos;
    this.scarfBasePosB = scarfClothB.basePos;
    this.scarfTailA = new THREE.Mesh(this.scarfGeoA, scarfCrimson);
    this.scarfTailA.position.set(-0.044, 0.46, 0.115);
    this.scarfTailA.rotation.x = 0.78;
    this.scarfTailB = new THREE.Mesh(this.scarfGeoB, scarfCrimson);
    this.scarfTailB.position.set(0.044, 0.45, 0.115);
    this.scarfTailB.rotation.x = 0.86;

    const tailCloth = createWindClothGeometry(0.145, 0.185, 0.26, 3, 6, 0.022);
    this.jacketTailGeo = this.addGeo(tailCloth.geo);
    this.jacketTailBasePos = tailCloth.basePos;
    const jacketTailMat = this.addMat(
      new THREE.MeshPhysicalMaterial({
        map: leatherPbr.map,
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.65, 0.65),
        roughnessMap: leatherPbr.roughnessMap,
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0.03,
        sheen: 0.18,
        sheenRoughness: 0.86,
        sheenColor: new THREE.Color(0xc89e76),
        envMapIntensity: 0.42,
        side: THREE.DoubleSide,
      })
    );
    this.jacketTailL = new THREE.Mesh(this.jacketTailGeo, jacketTailMat);
    this.jacketTailL.position.set(-0.088, 0.09, 0.125);
    this.jacketTailL.rotation.set(0.42, -0.14, 0.08);
    this.jacketTailL.castShadow = true;
    this.jacketTailR = new THREE.Mesh(this.jacketTailGeo, jacketTailMat);
    this.jacketTailR.position.set(0.088, 0.09, 0.125);
    this.jacketTailR.rotation.set(0.42, 0.14, -0.08);
    this.jacketTailR.castShadow = true;

    this.torsoGroup.add(
      this.chestMesh,
      this.packGroup,
      this.bandanaMesh,
      this.scarfTailA,
      this.scarfTailB,
      this.jacketTailL,
      this.jacketTailR
    );

    // --- CONTOURED MOTOCROSS HELMET + CURVED PEAK + IRIDIUM MIRROR GOGGLES ---
    this.headGroup.position.set(0, 0.59, -0.02);
    this.headGroup.rotation.x = -0.22;
    this.torsoGroup.add(this.headGroup);

    const helmet = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.156, 20, 16)), helmetShell);
    helmet.scale.set(0.92, 1.0, 1.15);
    helmet.castShadow = true;

    const stripe = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(0.155, 0.020, 8, 22, Math.PI * 1.18)),
      helmetStripe
    );
    stripe.rotation.y = Math.PI * 0.5;
    stripe.rotation.z = -0.24;
    stripe.scale.set(1.13, 1.0, 1.0);

    // Curved aerodynamic motocross helmet peak (replaces flat box!)
    const peakGeo = this.addGeo(createCurvedFenderGeometry(0.20, 0.19, 0.12, 0.045, 0.014));
    const visorPeak = new THREE.Mesh(peakGeo, helmetStripe);
    visorPeak.position.set(0, 0.115, -0.05);
    visorPeak.rotation.x = 0.12;
    visorPeak.castShadow = true;

    // Rear helmet aero spoiler lip
    const rearLip = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.16, 0.032, 0.065)), armorPolymer);
    rearLip.position.set(0, 0.04, 0.165);
    rearLip.rotation.x = 0.35;

    // Sculpted wraparound chin bar + recessed dark breath vent
    const chinGuard = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.068, 0.10, 6, 10)), helmetShell);
    chinGuard.rotation.z = Math.PI * 0.5;
    chinGuard.position.set(0, -0.062, -0.145);

    const chinVent = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.08, 0.045, 0.035)), armorPolymer);
    chinVent.position.set(0, -0.062, -0.205);

    // Curved gold-iridium motocross goggles inside a matte black frame + wraparound elastic strap
    const goggleFrame = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(0.145, 0.142, 0.088, 16, 1, true, Math.PI * 0.68, Math.PI * 0.64)),
      armorPolymer
    );
    goggleFrame.position.set(0, 0.018, -0.028);

    const goggleLens = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(0.149, 0.146, 0.068, 16, 1, true, Math.PI * 0.72, Math.PI * 0.56)),
      goggleIridium
    );
    goggleLens.position.set(0, 0.018, -0.028);

    const goggleStrap = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(0.148, 0.017, 6, 20)),
      darkLeather
    );
    goggleStrap.rotation.x = Math.PI * 0.5;
    goggleStrap.position.set(0, 0.015, 0.01);
    goggleStrap.scale.set(0.94, 1.14, 1.0);

    this.headGroup.add(helmet, stripe, visorPeak, rearLip, chinGuard, chinVent, goggleFrame, goggleLens, goggleStrap);

    // Tucked motocross helmet eye anchor so handlebars, rally dash, left hand on grip & right gun hand frame Helmet Cam cleanly
    this.helmetCamAnchor.position.set(0, -0.09, -0.10);
    this.headGroup.add(this.helmetCamAnchor);

    // --- 2-BONE IK LEFT ARM (UPPER ARM + ELBOW ARMOR + FOREARM + SCULPTED MOTO GLOVE ON HANDLEBAR) ---
    // Upper arm L1 = 0.36m along local -Z, forearm L2 = 0.38m along local -Z -> exact analytical IK locks glove to live grip!
    this.leftArmGroup.position.set(-0.21, 0.40, -0.02);
    this.torsoGroup.add(this.leftArmGroup);

    const upperArmLGeo = this.addGeo(new THREE.CylinderGeometry(0.042, 0.050, 0.36, 10));
    upperArmLGeo.rotateX(Math.PI * 0.5);
    const upperArmL = new THREE.Mesh(upperArmLGeo, jacketLeather);
    upperArmL.position.set(0, 0, -0.18);
    upperArmL.castShadow = true;

    const shoulderCapL = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.050, 8, 8)), jacketLeather);
    const elbowL = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.050, 10, 8)), armorPolymer);
    elbowL.position.set(0, 0, -0.36);
    this.leftUpperArm.add(shoulderCapL, upperArmL, elbowL);

    const foreArmLGeo = this.addGeo(new THREE.CylinderGeometry(0.034, 0.042, 0.31, 10));
    foreArmLGeo.rotateX(Math.PI * 0.5);
    const foreArmL = new THREE.Mesh(foreArmLGeo, jacketLeather);
    foreArmL.position.set(0, 0, -0.155);
    foreArmL.castShadow = true;

    const cuffLGeo = this.addGeo(new THREE.CylinderGeometry(0.039, 0.036, 0.078, 10));
    cuffLGeo.rotateX(Math.PI * 0.5);
    const cuffL = new THREE.Mesh(cuffLGeo, darkLeather);
    cuffL.position.set(0, 0, -0.315);

    const cuffStrapL = new THREE.Mesh(this.addGeo(new THREE.TorusGeometry(0.038, 0.006, 6, 12)), armorPolymer);
    cuffStrapL.position.set(0, 0, -0.318);

    // Sculpted motocross left glove wrapping solidly around the left rubber bar grip + clutch lever fingers
    const leftHandGroup = new THREE.Group();
    leftHandGroup.position.set(0, 0, -0.38);
    leftHandGroup.rotation.y = -0.22;

    const palmL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.086, 0.036, 0.082)), darkLeather);
    palmL.position.set(0, 0.016, 0.010);
    palmL.castShadow = true;

    const knuckleGuardL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.082, 0.015, 0.025)), armorPolymer);
    knuckleGuardL.position.set(0, 0.034, -0.015);

    const fingersFrontL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.080, 0.048, 0.030)), darkLeather);
    fingersFrontL.position.set(0, -0.002, -0.032);
    fingersFrontL.rotation.x = 0.25;

    const fingersUnderL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.076, 0.022, 0.042)), darkLeather);
    fingersUnderL.position.set(0, -0.026, -0.008);

    const clutchFingersL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.034, 0.015, 0.046)), darkLeather);
    clutchFingersL.position.set(0.020, 0.008, -0.052);
    clutchFingersL.rotation.x = 0.14;

    const thumbL = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.013, 0.038, 4, 8)), darkLeather);
    thumbL.position.set(0.042, -0.005, 0.006);
    thumbL.rotation.set(0.18, 0, 0.42);

    leftHandGroup.add(palmL, knuckleGuardL, fingersFrontL, fingersUnderL, clutchFingersL, thumbL);
    this.leftForeArm.add(foreArmL, cuffL, cuffStrapL, leftHandGroup);
    this.leftArmGroup.add(this.leftUpperArm, this.leftForeArm);

    // --- ARTICULATED RIGHT ARM + SCULPTED GLOVED PISTOL HAND + FRONTIER HEAVY .44 REVOLVER ---
    this.rightArmPivot.position.set(0.21, 0.40, -0.03);
    this.torsoGroup.add(this.rightArmPivot);

    const upperArmRGeo = this.addGeo(new THREE.CylinderGeometry(0.042, 0.050, 0.25, 10));
    upperArmRGeo.rotateX(Math.PI * 0.5);
    const upperArmR = new THREE.Mesh(upperArmRGeo, jacketLeather);
    upperArmR.position.set(0.009, -0.010, -0.12);
    upperArmR.rotation.set(-0.08, -0.06, 0);
    upperArmR.castShadow = true;

    const elbowR = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.048, 10, 8)), armorPolymer);
    elbowR.position.set(0.016, -0.020, -0.24);

    const foreArmRGeo = this.addGeo(new THREE.CylinderGeometry(0.034, 0.042, 0.24, 10));
    foreArmRGeo.rotateX(Math.PI * 0.5);
    const foreArmR = new THREE.Mesh(foreArmRGeo, jacketLeather);
    foreArmR.position.set(0.017, -0.021, -0.355);
    foreArmR.castShadow = true;

    const cuffRGeo = this.addGeo(new THREE.CylinderGeometry(0.040, 0.036, 0.078, 10));
    cuffRGeo.rotateX(Math.PI * 0.5);
    const cuffR = new THREE.Mesh(cuffRGeo, darkLeather);
    cuffR.position.set(0.018, -0.022, -0.455);

    const cuffStrapR = new THREE.Mesh(this.addGeo(new THREE.TorusGeometry(0.039, 0.006, 6, 12)), armorPolymer);
    cuffStrapR.position.set(0.018, -0.022, -0.458);

    // Sculpted gloved right hand wrapped tightly around the revolver's walnut grip & trigger guard (zero air gap!)
    const rightHandGroup = new THREE.Group();
    rightHandGroup.position.set(0.018, -0.030, -0.500);

    const palmR = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.060, 0.086, 0.062)), darkLeather);
    palmR.position.set(0, 0.002, 0.012);
    palmR.rotation.x = 0.26;
    palmR.castShadow = true;

    const webHandR = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.026, 0.034, 5, 8)), darkLeather);
    webHandR.rotation.x = Math.PI * 0.5;
    webHandR.position.set(0, 0.022, 0.022);

    const knuckleGuardR = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.018, 0.066, 0.024)), armorPolymer);
    knuckleGuardR.position.set(0.028, -0.006, -0.006);
    knuckleGuardR.rotation.x = 0.26;

    // 3 lower fingers (middle, ring, pinky) curled cleanly around front of walnut grip
    const fingersWrapR = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.056, 0.070, 0.030)), darkLeather);
    fingersWrapR.position.set(0, -0.015, -0.030);
    fingersWrapR.rotation.x = 0.28;

    // Index trigger finger reaching forward along right frame into the brass trigger guard
    const triggerFingerA = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.0105, 0.042, 4, 8)), darkLeather);
    triggerFingerA.rotation.x = Math.PI * 0.5;
    triggerFingerA.position.set(0.022, 0.020, -0.036);

    const triggerFingerTip = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.0095, 0.024, 4, 8)), darkLeather);
    triggerFingerTip.rotation.z = Math.PI * 0.5;
    triggerFingerTip.position.set(0.008, 0.018, -0.060);

    // Opposing thumb tucked along left side of frame behind the revolving brass cylinder
    const thumbR = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.013, 0.054, 4, 8)), darkLeather);
    thumbR.rotation.set(Math.PI * 0.5 - 0.20, 0.14, 0);
    thumbR.position.set(-0.025, 0.038, -0.014);

    rightHandGroup.add(palmR, webHandR, knuckleGuardR, fingersWrapR, triggerFingerA, triggerFingerTip, thumbR);

    // Sculpted Frontier Heavy .44 Six-Shooter Revolver seated directly inside the gloved right hand
    const pistolGroup = new THREE.Group();
    pistolGroup.position.set(0.018, 0.008, -0.530);

    // Receiver frame & top strap
    const frameBody = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.040, 0.068, 0.14)), gunBluedSteel);
    frameBody.position.set(0, 0.026, -0.02);
    frameBody.castShadow = true;

    // Octagonal heavy barrel + ventilated sighting rib + under-barrel ejector shroud + brass front blade sight
    const barrel = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.017, 0.018, 0.24, 8)), gunBluedSteel);
    barrel.rotation.x = Math.PI * 0.5;
    barrel.position.set(0, 0.046, -0.185);
    barrel.castShadow = true;

    const topRib = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.018, 0.014, 0.25)), gunBluedSteel);
    topRib.position.set(0, 0.063, -0.180);

    const underLug = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.011, 0.012, 0.20, 8)), gunBluedSteel);
    underLug.rotation.x = Math.PI * 0.5;
    underLug.position.set(0, 0.023, -0.165);

    const frontSight = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.008, 0.022, 0.024)), brassMetal);
    frontSight.position.set(0, 0.075, -0.285);

    // Revolving 6-shot cylinder with gleaming brass cartridge rims (spins cleanly on each shot!)
    this.revolverCylinder = new THREE.Group();
    this.revolverCylinder.position.set(0, 0.036, -0.035);
    const cylDrum = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.030, 0.030, 0.068, 12)), gunBluedSteel);
    cylDrum.rotation.x = Math.PI * 0.5;
    this.revolverCylinder.add(cylDrum);
    const brassRimUnit = new THREE.CylinderGeometry(0.0072, 0.0072, 0.072, 6);
    brassRimUnit.rotateX(Math.PI * 0.5);
    const rimParts: GeometryPartSpec[] = [];
    const rimDummy = new THREE.Object3D();
    for (let c = 0; c < 6; c++) {
      const ca = (c / 6) * Math.PI * 2;
      rimDummy.position.set(Math.cos(ca) * 0.0175, Math.sin(ca) * 0.0175, 0.001);
      rimDummy.updateMatrix();
      rimParts.push({ geo: brassRimUnit, matrix: rimDummy.matrix.clone() });
    }
    this.revolverCylinder.add(new THREE.Mesh(this.addGeo(mergeTransformedGeometries(rimParts)), brassMetal));
    brassRimUnit.dispose();

    // Cocked spur hammer + trigger guard loop
    this.revolverHammer = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.014, 0.042, 0.024)), gunBluedSteel);
    this.revolverHammer.position.set(0, 0.062, 0.042);
    this.revolverHammer.rotation.x = -0.45;

    const triggerGuard = new THREE.Mesh(this.addGeo(new THREE.TorusGeometry(0.024, 0.005, 6, 12)), brassMetal);
    triggerGuard.rotation.y = Math.PI * 0.5;
    triggerGuard.position.set(0, -0.016, -0.048);

    // Checkered walnut grip + sleek brass butt cap
    const grip = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.036, 0.118, 0.052)), gunWalnut);
    grip.position.set(0, -0.040, 0.030);
    grip.rotation.x = 0.28;
    const buttCap = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.036, 0.012, 0.048)), brassMetal);
    buttCap.position.set(0, -0.095, 0.045);
    buttCap.rotation.x = 0.28;

    this.pistolMuzzleAnchor.position.set(0, 0.046, -0.32);
    pistolGroup.add(
      frameBody,
      barrel,
      topRib,
      underLug,
      frontSight,
      this.revolverCylinder,
      this.revolverHammer,
      triggerGuard,
      grip,
      buttCap,
      this.pistolMuzzleAnchor
    );

    this.rightArmPivot.add(upperArmR, elbowR, foreArmR, cuffR, cuffStrapR, rightHandGroup, pistolGroup);

    // --- ARTICULATED LEGS, KNEE GUARDS & BUCKLED ARMORED MX BOOTS ---
    const buildLeg = (side: -1 | 1, group: THREE.Group) => {
      group.position.set(side * 0.15, -0.02, 0.0);
      this.riderGroup.add(group);

      const thigh = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.068, 0.24, 6, 10)), denimPants);
      thigh.position.set(side * 0.02, -0.14, -0.10);
      thigh.rotation.x = -0.68;
      thigh.castShadow = true;

      // Sculpted carbon/polymer motocross knee brace
      const kneePad = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.066, 10, 8)), armorPolymer);
      kneePad.scale.set(0.88, 1.12, 0.85);
      kneePad.position.set(side * 0.025, -0.25, -0.20);

      // Anatomical lathed motocross boot shin + foot toe-box + lug sole + 3 aluminum buckles
      const shin = new THREE.Mesh(this.addGeo(createContouredBootShinGeometry()), bootDark);
      shin.position.set(side * 0.02, -0.38, -0.11);
      shin.rotation.x = 0.24;
      shin.castShadow = true;

      const bootFoot = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.048, 0.14, 5, 8)), bootDark);
      bootFoot.rotation.x = Math.PI * 0.5;
      bootFoot.position.set(side * 0.02, -0.53, -0.15);
      bootFoot.castShadow = true;

      const bootSole = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.10, 0.026, 0.24)), armorPolymer);
      bootSole.position.set(side * 0.02, -0.568, -0.14);

      const buckleUnit = new THREE.BoxGeometry(0.024, 0.022, 0.055);
      const bklParts: GeometryPartSpec[] = [];
      const bklDummy = new THREE.Object3D();
      for (let b = 0; b < 3; b++) {
        bklDummy.position.set(side * 0.072, -0.31 - b * 0.072, -0.12 + b * 0.018);
        bklDummy.updateMatrix();
        bklParts.push({ geo: buckleUnit, matrix: bklDummy.matrix.clone() });
      }
      group.add(new THREE.Mesh(this.addGeo(mergeTransformedGeometries(bklParts)), buckleAlum));
      buckleUnit.dispose();

      group.add(thigh, kneePad, shin, bootFoot, bootSole);
    };
    buildLeg(-1, this.leftLegGroup);
    buildLeg(1, this.rightLegGroup);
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
    onWoodBridge = false
  ): void {
    this.windClock += dt;

    // Spin wheels proportionally to linear ground speed
    const angularVel = speed / 0.33;
    this.wheelAngle = (this.wheelAngle - angularVel * dt) % (Math.PI * 2);
    this.frontWheel.rotation.x = this.wheelAngle;
    this.rearWheel.rotation.x = this.wheelAngle;

    // Steering, suspension compression & subtle wooden plank chatter
    this.steeringGroup.rotation.y = -steerVisual * 0.35;
    const plankRattle =
      grounded && onWoodBridge && speed > 4
        ? Math.sin(this.windClock * (24 + speed * 1.4)) * 0.016 * Math.min(1, speed / 22)
        : 0;
    this.frontForkLower.position.y = -0.58 + frontComp * 0.16 + plankRattle;
    this.rearSwingarm.rotation.x = -rearComp * 0.24 + plankRattle * 0.8;

    // Contact shadow grounds tires on planks/sand and fades cleanly during big air
    this.contactShadow.visible = grounded;
    this.contactShadowMat.opacity = grounded ? 0.72 : 0.0;

    // Brake light intensifies cleanly when braking
    this.tailLightMat.emissiveIntensity = braking ? 3.8 : 1.3;

    // Smoothly blend stunt limb poses
    const targetNac = stuntPose === 'nacnac' ? 1 : 0;
    const targetSup = stuntPose === 'superman' ? 1 : 0;
    const blendRate = Math.min(1, dt * 11.0);
    this.nacBlend += (targetNac - this.nacBlend) * blendRate;
    this.superBlend += (targetSup - this.superBlend) * blendRate;

    // Dynamic rider body lean into turns + stunt poses (tame extreme Superman torso pitch in Helmet Cam)
    const fpStuntScale = this.isFirstPerson ? 0.35 : 1.0;
    this.riderGroup.position.set(
      0,
      0.92 + this.superBlend * 0.14 * fpStuntScale,
      0.18 + this.superBlend * 0.65 * fpStuntScale
    );
    this.torsoGroup.rotation.x = 0.30 + this.superBlend * 0.95 * fpStuntScale;
    this.torsoGroup.rotation.z = (-steerVisual * 0.24 + this.nacBlend * 0.22) * (this.isFirstPerson ? 0.45 : 1.0);

    // Live vertex-rippling wind cloth on bandana tails & split gunslinger jacket coattails
    const windSpeed = 0.25 + Math.min(1.0, speed / 26.0);
    const flutterA = Math.sin(this.windClock * (11.0 + windSpeed * 12.0)) * 0.18 * windSpeed;
    const flutterB = Math.cos(this.windClock * (13.5 + windSpeed * 11.0) + 1.1) * 0.20 * windSpeed;
    this.scarfTailA.rotation.set(0.62 + windSpeed * 0.56 + flutterA, flutterB * 0.45 - steerVisual * 0.22, -0.16);
    this.scarfTailB.rotation.set(0.68 + windSpeed * 0.52 - flutterB, flutterA * 0.45 - steerVisual * 0.22, 0.16);
    this.deformClothRibbon(this.scarfGeoA, this.scarfBasePosA, 0.40, windSpeed, steerVisual, 0.0, 0.046);
    this.deformClothRibbon(this.scarfGeoB, this.scarfBasePosB, 0.36, windSpeed, steerVisual, 1.9, 0.042);

    const coatLift = 0.36 + windSpeed * 0.44 + (grounded ? 0 : 0.18);
    this.jacketTailL.rotation.set(coatLift + flutterA * 0.4, -0.14 - steerVisual * 0.16, 0.08 + windSpeed * 0.08);
    this.jacketTailR.rotation.set(coatLift - flutterB * 0.4, 0.14 - steerVisual * 0.16, -0.08 - windSpeed * 0.08);
    this.deformClothRibbon(this.jacketTailGeo, this.jacketTailBasePos, 0.26, windSpeed, steerVisual, 0.8, 0.026);

    // Legs stretch back in Superman or swing right leg across seat in Nac-Nac
    this.leftLegGroup.rotation.x = this.superBlend * 1.25;
    this.leftLegGroup.rotation.z = -this.nacBlend * 0.2;
    this.rightLegGroup.rotation.x = this.superBlend * 1.28 + this.nacBlend * 0.55;
    this.rightLegGroup.rotation.z = this.nacBlend * 0.95;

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
    this.chestMesh.visible = !active;
    this.packGroup.visible = !active;
    this.bandanaMesh.visible = !active;
    this.scarfTailA.visible = !active;
    this.scarfTailB.visible = !active;
    this.pelvisMesh.visible = !active;
    this.beltGroup.visible = !active;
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

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
