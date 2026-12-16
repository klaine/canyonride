import * as THREE from 'three';

export type RiderStuntPose = 'none' | 'nacnac' | 'superman';

function createMotoPlasticTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  // Base sun-baked KTM/desert motocross burnt orange
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#e35c20');
  grad.addColorStop(0.7, '#cf4d18');
  grad.addColorStop(1, '#9d4a26'); // dusty lower edge
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Diagonal cream + charcoal racing graphics
  ctx.fillStyle = '#f2e6cf';
  ctx.beginPath();
  ctx.moveTo(0, 88);
  ctx.lineTo(256, 42);
  ctx.lineTo(256, 76);
  ctx.lineTo(0, 122);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#262426';
  ctx.beginPath();
  ctx.moveTo(0, 126);
  ctx.lineTo(256, 80);
  ctx.lineTo(256, 98);
  ctx.lineTo(0, 144);
  ctx.closePath();
  ctx.fill();

  // Desert dust splatter & scuff streaks
  for (let i = 0; i < 160; i++) {
    const x = (i * 73.1) % 256;
    const y = 140 + ((i * 41.7) % 116);
    const r = 1 + (i % 4);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(182, 122, 76, 0.22)' : 'rgba(65, 42, 26, 0.16)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createLeatherJacketTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#6c4128');
  grad.addColorStop(0.5, '#59331e');
  grad.addColorStop(1, '#4a2b1a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Leather grain & desert dust patina
  for (let i = 0; i < 650; i++) {
    const x = (i * 59.3) % 256;
    const y = (i * 97.1) % 256;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(170, 118, 78, 0.12)' : 'rgba(26, 14, 8, 0.14)';
    ctx.fillRect(x, y, 3, 2);
  }

  // Back yoke & stitched Moto jacket panel seams
  ctx.strokeStyle = 'rgba(28, 16, 10, 0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(20, 22, 216, 212);
  ctx.beginPath();
  ctx.moveTo(20, 88);
  ctx.lineTo(236, 88);
  ctx.moveTo(128, 88);
  ctx.lineTo(128, 234);
  ctx.stroke();

  // Subtle weathered ochre back stripe
  ctx.fillStyle = 'rgba(214, 156, 82, 0.28)';
  ctx.fillRect(24, 72, 208, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createKnobbyTireTextures(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const cDiff = document.createElement('canvas');
  cDiff.width = 128;
  cDiff.height = 128;
  const ctxD = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = 128;
  cBump.height = 128;
  const ctxB = cBump.getContext('2d')!;

  // Dusty rubber base (canyon clay settles inside tread grooves)
  ctxD.fillStyle = '#3b2b20';
  ctxD.fillRect(0, 0, 128, 128);
  ctxB.fillStyle = '#303030';
  ctxB.fillRect(0, 0, 128, 128);

  // Staggered off-road knobby lugs
  for (let row = 0; row < 8; row++) {
    const y = row * 16;
    const shift = (row % 2) * 16;
    for (let col = 0; col < 4; col++) {
      const x = (col * 32 + shift) % 128;
      ctxD.fillStyle = '#1b1a1c';
      ctxD.fillRect(x + 3, y + 3, 22, 10);
      ctxB.fillStyle = '#e8e8e8';
      ctxB.fillRect(x + 3, y + 3, 22, 10);
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(8, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(8, 2);
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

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

  // Anchors for camera, pistol muzzle, and exhaust
  readonly helmetCamAnchor = new THREE.Object3D();
  readonly pistolMuzzleAnchor = new THREE.Object3D();
  readonly exhaustAnchor = new THREE.Object3D();

  private pistolRecoil = 0;
  private wheelAngle = 0;
  private nacBlend = 0;
  private superBlend = 0;
  private windClock = 0;

  private scarfTailA!: THREE.Mesh;
  private scarfTailB!: THREE.Mesh;
  private contactShadow!: THREE.Mesh;
  private contactShadowMat!: THREE.MeshBasicMaterial;
  private tailLightMat!: THREE.MeshStandardMaterial;

  // Materials, textures & geometries for cleanup
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly textures: THREE.Texture[] = [];

  constructor() {
    this.buildBike();
    this.buildRider();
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
    const motoTex = this.addTex(createMotoPlasticTexture());
    const knobby = createKnobbyTireTextures();
    this.addTex(knobby.map);
    this.addTex(knobby.bumpMap);
    const shadowTex = this.addTex(createContactShadowTexture());

    const plasticOrange = this.addMat(
      new THREE.MeshStandardMaterial({
        map: motoTex,
        color: 0xffffff,
        roughness: 0.42,
        metalness: 0.06,
      })
    );
    const plasticAccent = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd6511c, roughness: 0.38, metalness: 0.08 })
    );
    const frameDark = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x222327, roughness: 0.50, metalness: 0.74 })
    );
    const chromeMetal = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xcfd4db, roughness: 0.26, metalness: 0.90 })
    );
    const exhaustHeat = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x8f7e6e, roughness: 0.36, metalness: 0.84 })
    );
    const goldAnodized = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd8a038, roughness: 0.28, metalness: 0.85 })
    );
    const tireRubber = this.addMat(
      new THREE.MeshStandardMaterial({
        map: knobby.map,
        bumpMap: knobby.bumpMap,
        bumpScale: 0.035,
        roughness: 0.92,
        metalness: 0.02,
      })
    );
    const seatVinyl = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x26211e, roughness: 0.82, metalness: 0.04 })
    );
    const creamNumber = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xebe0cc, roughness: 0.52, metalness: 0.05 })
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

    // Soft grounding contact shadow right under the wheels (fades when airborne)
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
      this.addGeo(new THREE.PlaneGeometry(1.05, 2.35)),
      this.contactShadowMat
    );
    this.contactShadow.rotation.x = -Math.PI * 0.5;
    this.contactShadow.position.set(0, 0.035, 0.05);
    this.root.add(this.contactShadow);

    // Bike faces -Z forward in local space
    // Tubular steel trellis frame + bash plate + finned engine
    const frameSpine = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.095, 0.84, 5, 8)), frameDark);
    frameSpine.rotation.x = Math.PI * 0.5 - 0.14;
    frameSpine.position.set(0, 0.72, -0.05);
    frameSpine.castShadow = true;

    const engineBlock = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.15, 0.17, 0.34, 8)), chromeMetal);
    engineBlock.rotation.z = Math.PI * 0.5;
    engineBlock.position.set(0, 0.48, -0.04);
    engineBlock.castShadow = true;

    const engineHead = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.22, 0.26)), chromeMetal);
    engineHead.position.set(0, 0.62, -0.08);
    engineHead.rotation.x = 0.24;

    const bashPlate = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.26, 0.055, 0.50)), chromeMetal);
    bashPlate.position.set(0, 0.30, -0.06);

    // Sculpted fuel tank + twin angled radiator shrouds
    const fuelTank = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.155, 0.32, 6, 10)), plasticOrange);
    fuelTank.rotation.x = Math.PI * 0.5 + 0.26;
    fuelTank.scale.set(1.12, 1.0, 0.85);
    fuelTank.position.set(0, 0.88, -0.25);
    fuelTank.castShadow = true;

    const shroudGeo = this.addGeo(new THREE.BoxGeometry(0.045, 0.28, 0.42));
    for (const side of [-1, 1]) {
      const shroud = new THREE.Mesh(shroudGeo, plasticOrange);
      shroud.position.set(side * 0.185, 0.80, -0.32);
      shroud.rotation.set(0.26, side * 0.16, -side * 0.14);
      shroud.castShadow = true;
      this.chassisGroup.add(shroud);
    }

    // Contoured moto saddle
    const seat = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.11, 0.52, 5, 10)), seatVinyl);
    seat.rotation.x = Math.PI * 0.5 - 0.10;
    seat.scale.set(1.08, 1.0, 0.68);
    seat.position.set(0, 0.87, 0.24);
    seat.castShadow = true;

    // Tapered motocross rear fender + LED taillight + mudflap
    const rearFenderA = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.055, 0.36)), plasticOrange);
    rearFenderA.position.set(0, 0.88, 0.62);
    rearFenderA.rotation.x = 0.16;
    rearFenderA.castShadow = true;

    const rearFenderTip = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.16, 0.042, 0.32)), plasticAccent);
    rearFenderTip.position.set(0, 0.94, 0.90);
    rearFenderTip.rotation.x = 0.28;
    rearFenderTip.castShadow = true;

    const tailLight = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.11, 0.045, 0.05)), this.tailLightMat);
    tailLight.position.set(0, 0.87, 0.94);

    // Tapered side number plates
    const sidePlateGeo = this.addGeo(new THREE.BoxGeometry(0.04, 0.19, 0.44));
    for (const side of [-1, 1]) {
      const sp = new THREE.Mesh(sidePlateGeo, creamNumber);
      sp.position.set(side * 0.155, 0.77, 0.48);
      sp.rotation.set(0.18, -side * 0.08, side * 0.10);
      sp.castShadow = true;
      this.chassisGroup.add(sp);
    }

    // Curved exhaust mid-pipe + brushed canister muffler + dark endcap
    const exhaustPipe = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.028, 0.032, 0.56, 8)), exhaustHeat);
    exhaustPipe.rotation.x = Math.PI * 0.5 - 0.35;
    exhaustPipe.position.set(0.165, 0.58, 0.18);

    const muffler = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.058, 0.050, 0.52, 10)), chromeMetal);
    muffler.rotation.x = Math.PI * 0.5 - 0.22;
    muffler.position.set(0.185, 0.76, 0.58);
    muffler.castShadow = true;

    const mufflerTip = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.034, 0.045, 0.08, 8)), frameDark);
    mufflerTip.rotation.x = Math.PI * 0.5 - 0.22;
    mufflerTip.position.set(0.185, 0.82, 0.85);

    this.exhaustAnchor.position.set(0.185, 0.83, 0.90);
    this.chassisGroup.add(this.exhaustAnchor);

    // Rear mono-shock coil spring
    const shock = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.34, 8)), goldAnodized);
    shock.position.set(0, 0.62, 0.24);
    shock.rotation.x = 0.42;

    // Footpegs
    const pegs = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.025, 0.025, 0.56, 6)), frameDark);
    pegs.rotation.z = Math.PI * 0.5;
    pegs.position.set(0, 0.36, 0.10);

    this.chassisGroup.add(
      frameSpine,
      engineBlock,
      engineHead,
      bashPlate,
      fuelTank,
      seat,
      rearFenderA,
      rearFenderTip,
      tailLight,
      exhaustPipe,
      muffler,
      mufflerTip,
      shock,
      pegs
    );

    // Steering assembly (USD gold forks + handlebars + handguards + high motocross fender)
    this.steeringGroup.position.set(0, 0.94, -0.48);
    this.steeringGroup.rotation.x = 0.38; // rake angle (~22 deg)
    this.chassisGroup.add(this.steeringGroup);

    const forkUpperGeo = this.addGeo(new THREE.CylinderGeometry(0.030, 0.028, 0.54, 10));
    const forkUL = new THREE.Mesh(forkUpperGeo, goldAnodized);
    forkUL.position.set(-0.125, -0.18, 0);
    const forkUR = new THREE.Mesh(forkUpperGeo, goldAnodized);
    forkUR.position.set(0.125, -0.18, 0);

    const tripleClamp = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.30, 0.055, 0.11)), frameDark);
    tripleClamp.position.set(0, 0.06, 0);

    // Front number plate & high motocross fender
    const frontPlate = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.25, 0.07)), creamNumber);
    frontPlate.position.set(0, 0.05, -0.075);
    const frontFender = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.18, 0.045, 0.56)), plasticOrange);
    frontFender.position.set(0, -0.16, -0.23);
    frontFender.rotation.x = -0.24;
    frontFender.castShadow = true;

    // Handlebars + grips + barkbuster handguards
    const barCenter = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.78, 8)), chromeMetal);
    barCenter.rotation.z = Math.PI * 0.5;
    barCenter.position.set(0, 0.16, 0.02);

    const gripGeo = this.addGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.15, 8));
    const guardGeo = this.addGeo(new THREE.BoxGeometry(0.16, 0.085, 0.035));
    for (const side of [-1, 1]) {
      const grip = new THREE.Mesh(gripGeo, seatVinyl);
      grip.rotation.z = Math.PI * 0.5;
      grip.position.set(side * 0.34, 0.16, 0.02);
      const guard = new THREE.Mesh(guardGeo, plasticAccent);
      guard.position.set(side * 0.34, 0.17, -0.06);
      guard.rotation.y = -side * 0.22;
      this.steeringGroup.add(grip, guard);
    }

    const pad = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.22, 8)), plasticAccent);
    pad.rotation.z = Math.PI * 0.5;
    pad.position.set(0, 0.16, 0.02);

    this.steeringGroup.add(forkUL, forkUR, tripleClamp, frontPlate, frontFender, barCenter, pad);

    // Front fork lowers + front wheel
    this.frontForkLower.position.set(0, -0.58, 0);
    this.steeringGroup.add(this.frontForkLower);

    const forkLowerGeo = this.addGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.42, 8));
    const forkLL = new THREE.Mesh(forkLowerGeo, chromeMetal);
    forkLL.position.set(-0.125, 0.12, 0);
    const forkLR = new THREE.Mesh(forkLowerGeo, chromeMetal);
    forkLR.position.set(0.125, 0.12, 0);
    this.frontForkLower.add(forkLL, forkLR);

    this.buildWheel(this.frontWheel, 0.34, 0.09, tireRubber, chromeMetal, frameDark);
    this.frontWheel.position.set(0, -0.05, 0);
    this.frontForkLower.add(this.frontWheel);

    // Rear swingarm + rear wheel
    this.rearSwingarm.position.set(0, 0.44, 0.14);
    this.chassisGroup.add(this.rearSwingarm);

    const swingBeamGeo = this.addGeo(new THREE.BoxGeometry(0.052, 0.085, 0.64));
    const swingL = new THREE.Mesh(swingBeamGeo, chromeMetal);
    swingL.position.set(-0.135, -0.04, 0.30);
    const swingR = new THREE.Mesh(swingBeamGeo, chromeMetal);
    swingR.position.set(0.135, -0.04, 0.30);
    this.rearSwingarm.add(swingL, swingR);

    this.buildWheel(this.rearWheel, 0.33, 0.125, tireRubber, chromeMetal, frameDark);
    this.rearWheel.position.set(0, -0.06, 0.60);
    this.rearSwingarm.add(this.rearWheel);
  }

  private buildWheel(
    target: THREE.Group,
    radius: number,
    width: number,
    tireMat: THREE.Material,
    rimMat: THREE.Material,
    discMat: THREE.Material
  ): void {
    const tire = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius - width * 0.45, width * 0.48, 12, 26)),
      tireMat
    );
    tire.rotation.y = Math.PI * 0.5;
    tire.castShadow = true;

    const rim = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius - width * 0.85, 0.022, 8, 22)),
      rimMat
    );
    rim.rotation.y = Math.PI * 0.5;

    const hub = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(0.056, 0.056, width * 1.18, 10)),
      rimMat
    );
    hub.rotation.z = Math.PI * 0.5;

    // Brake rotor / sprocket disc
    const rotor = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(radius * 0.44, radius * 0.44, 0.012, 12)),
      discMat
    );
    rotor.rotation.z = Math.PI * 0.5;
    rotor.position.x = -width * 0.48;

    // Cross spokes so wheel spin reads vividly
    const spokeGeo = this.addGeo(new THREE.BoxGeometry(0.011, radius * 1.56, 0.014));
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Mesh(spokeGeo, rimMat);
      sp.rotation.x = (i * Math.PI) / 6;
      target.add(sp);
    }

    target.add(tire, rim, hub, rotor);
  }

  private chestMesh!: THREE.Mesh;
  private packMesh!: THREE.Mesh;
  private bandanaMesh!: THREE.Mesh;
  private pelvisMesh!: THREE.Mesh;

  private buildRider(): void {
    const leatherTex = this.addTex(createLeatherJacketTexture());

    const jacketLeather = this.addMat(
      new THREE.MeshStandardMaterial({
        map: leatherTex,
        color: 0xffffff,
        roughness: 0.82,
        metalness: 0.04,
      })
    );
    const packCanvas = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x8a7558, roughness: 0.90, metalness: 0.0 })
    );
    const strapDark = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x2a1f18, roughness: 0.78 })
    );
    const denimPants = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x2c3645, roughness: 0.88, metalness: 0.02 })
    );
    const bootDark = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x1d1714, roughness: 0.68, metalness: 0.08 })
    );
    const scarfCrimson = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xb82c1e, roughness: 0.84, side: THREE.DoubleSide })
    );
    const helmetShell = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xf0e7d8, roughness: 0.28, metalness: 0.14 })
    );
    const helmetStripe = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd9511f, roughness: 0.34, metalness: 0.10 })
    );
    const goggleGold = this.addMat(
      new THREE.MeshStandardMaterial({
        color: 0xffaa33,
        emissive: 0x4a2403,
        roughness: 0.12,
        metalness: 0.92,
      })
    );
    const gloveMat = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x241d19, roughness: 0.76 })
    );
    const gunSteel = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x383c42, roughness: 0.25, metalness: 0.92 })
    );
    const gunGrip = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x6e3b1e, roughness: 0.7 })
    );

    this.riderGroup.position.set(0, 0.92, 0.18);
    this.chassisGroup.add(this.riderGroup);

    // Pelvis (rounded capsule instead of sharp box)
    this.pelvisMesh = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.11, 0.14, 5, 10)), denimPants);
    this.pelvisMesh.rotation.z = Math.PI * 0.5;
    this.pelvisMesh.castShadow = true;
    this.riderGroup.add(this.pelvisMesh);

    // Torso (anatomical tapered upper chest + rugged desert trail pack + flapping bandana tails!)
    this.torsoGroup.position.set(0, 0.06, -0.02);
    this.torsoGroup.rotation.x = 0.30; // aggressive forward attack stance
    this.riderGroup.add(this.torsoGroup);

    this.chestMesh = new THREE.Mesh(
      this.addGeo(new THREE.CapsuleGeometry(0.155, 0.26, 6, 12)),
      jacketLeather
    );
    this.chestMesh.scale.set(1.18, 1.0, 0.78);
    this.chestMesh.position.set(0, 0.25, 0);
    this.chestMesh.castShadow = true;

    // Rugged weathered desert trail pack + bedroll strapped to back (gives awesome 3rd-person hero silhouette!)
    this.packMesh = new THREE.Mesh(
      this.addGeo(new THREE.CapsuleGeometry(0.105, 0.20, 5, 10)),
      packCanvas
    );
    this.packMesh.scale.set(1.15, 1.0, 0.65);
    this.packMesh.position.set(0, 0.26, 0.14);
    this.packMesh.castShadow = true;

    const packStrap = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.04, 0.16)), strapDark);
    packStrap.position.set(0, 0.28, 0.14);
    this.packMesh.add(packStrap);

    this.bandanaMesh = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.11, 0.135, 0.10, 10)), scarfCrimson);
    this.bandanaMesh.position.set(0, 0.48, -0.01);

    // Twin wind-whipped crimson bandana ribbons trailing behind the neck
    const tailGeo = this.addGeo(new THREE.PlaneGeometry(0.085, 0.36, 1, 3));
    tailGeo.translate(0, -0.18, 0);
    this.scarfTailA = new THREE.Mesh(tailGeo, scarfCrimson);
    this.scarfTailA.position.set(-0.04, 0.46, 0.11);
    this.scarfTailA.rotation.x = 0.85;
    this.scarfTailB = new THREE.Mesh(tailGeo, scarfCrimson);
    this.scarfTailB.position.set(0.04, 0.45, 0.11);
    this.scarfTailB.rotation.x = 0.95;

    this.torsoGroup.add(this.chestMesh, this.packMesh, this.bandanaMesh, this.scarfTailA, this.scarfTailB);

    // Head + Contoured Motocross Helmet + Crown Racing Stripe + Goggle Strap + Visor
    this.headGroup.position.set(0, 0.59, -0.02);
    this.headGroup.rotation.x = -0.22;
    this.torsoGroup.add(this.headGroup);

    const helmet = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.155, 16, 14)), helmetShell);
    helmet.scale.set(0.92, 1.0, 1.14);
    helmet.castShadow = true;

    // Burnt-orange center racing stripe visible right from chase camera
    const stripe = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(0.154, 0.018, 6, 18, Math.PI * 1.15)),
      helmetStripe
    );
    stripe.rotation.y = Math.PI * 0.5;
    stripe.rotation.z = -0.25;
    stripe.scale.set(1.12, 1.0, 1.0);

    // Dark elastic goggle strap wrapping around back of helmet
    const goggleStrap = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(0.148, 0.016, 6, 18)),
      strapDark
    );
    goggleStrap.rotation.x = Math.PI * 0.5;
    goggleStrap.position.set(0, 0.01, 0.01);
    goggleStrap.scale.set(0.94, 1.13, 1.0);

    const visor = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.19, 0.032, 0.18)), helmetStripe);
    visor.position.set(0, 0.10, -0.16);
    visor.rotation.x = 0.18;

    const chinGuard = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.068, 0.10, 5, 8)), helmetShell);
    chinGuard.rotation.z = Math.PI * 0.5;
    chinGuard.position.set(0, -0.06, -0.14);

    const goggles = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.075, 0.06)), goggleGold);
    goggles.position.set(0, 0.02, -0.15);

    this.headGroup.add(helmet, stripe, goggleStrap, visor, chinGuard, goggles);

    // Helmet 1st-person camera eye anchor slightly in front of goggles
    this.helmetCamAnchor.position.set(0, 0.04, -0.18);
    this.headGroup.add(this.helmetCamAnchor);

    // Left Arm (capsule upper/forearm with shoulder pad + moto glove)
    this.leftArmGroup.position.set(-0.21, 0.40, -0.02);
    this.torsoGroup.add(this.leftArmGroup);
    const armMeshL = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.052, 0.38, 5, 8)), jacketLeather);
    armMeshL.rotation.x = Math.PI * 0.5 + 0.28;
    armMeshL.position.set(-0.04, -0.06, -0.23);
    armMeshL.castShadow = true;
    const gloveL = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.052, 8, 8)), gloveMat);
    gloveL.position.set(-0.04, -0.13, -0.45);
    this.leftArmGroup.add(armMeshL, gloveL);

    // Right Arm + Heavy Desert Pistol (rotates freely to aim at mouse crosshair)
    this.rightArmPivot.position.set(0.21, 0.40, -0.03);
    this.torsoGroup.add(this.rightArmPivot);

    const armMeshR = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.052, 0.36, 5, 8)), jacketLeather);
    armMeshR.rotation.x = Math.PI * 0.5;
    armMeshR.position.set(0.02, -0.01, -0.22);
    armMeshR.castShadow = true;
    const gloveR = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.052, 8, 8)), gloveMat);
    gloveR.position.set(0.02, -0.01, -0.44);

    // Heavy Desert Pistol oriented along -Z of rightArmPivot
    const pistolGroup = new THREE.Group();
    pistolGroup.position.set(0.02, 0.01, -0.50);

    const slide = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.048, 0.062, 0.24)), gunSteel);
    slide.position.set(0, 0.032, -0.07);
    slide.castShadow = true;
    const barrel = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.015, 0.016, 0.26, 8)), gunSteel);
    barrel.rotation.x = Math.PI * 0.5;
    barrel.position.set(0, 0.042, -0.09);
    const grip = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.044, 0.12, 0.06)), gunGrip);
    grip.position.set(0, -0.035, 0.02);
    grip.rotation.x = 0.22;

    this.pistolMuzzleAnchor.position.set(0, 0.042, -0.24);
    pistolGroup.add(slide, barrel, grip, this.pistolMuzzleAnchor);

    this.rightArmPivot.add(armMeshR, gloveR, pistolGroup);

    // Capsule Legs & Armored MX Boots
    const buildLeg = (side: -1 | 1, group: THREE.Group) => {
      group.position.set(side * 0.15, -0.02, 0.0);
      this.riderGroup.add(group);
      const thigh = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.066, 0.24, 5, 8)), denimPants);
      thigh.position.set(side * 0.02, -0.14, -0.10);
      thigh.rotation.x = -0.68;
      thigh.castShadow = true;
      const shin = new THREE.Mesh(this.addGeo(new THREE.CapsuleGeometry(0.062, 0.28, 5, 8)), bootDark);
      shin.position.set(side * 0.02, -0.38, -0.08);
      shin.rotation.x = 0.26;
      shin.castShadow = true;
      group.add(thigh, shin);
    };
    buildLeg(-1, this.leftLegGroup);
    buildLeg(1, this.rightLegGroup);
  }

  triggerRecoil(): void {
    this.pistolRecoil = 1.0;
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

    // Dynamic rider body lean into turns + stunt poses
    this.riderGroup.position.set(0, 0.92 + this.superBlend * 0.14, 0.18 + this.superBlend * 0.65);
    this.torsoGroup.rotation.x = 0.30 + this.superBlend * 0.95;
    this.torsoGroup.rotation.z = -steerVisual * 0.24 + this.nacBlend * 0.22;

    // Wind-whipped bandana tail flutter proportional to riding speed
    const windSpeed = 0.25 + Math.min(1.0, speed / 26.0);
    const flutterA = Math.sin(this.windClock * (11.0 + windSpeed * 12.0)) * 0.24 * windSpeed;
    const flutterB = Math.cos(this.windClock * (13.5 + windSpeed * 11.0) + 1.1) * 0.28 * windSpeed;
    this.scarfTailA.rotation.set(0.65 + windSpeed * 0.55 + flutterA, flutterB * 0.6, -0.18 + flutterA * 0.5);
    this.scarfTailB.rotation.set(0.72 + windSpeed * 0.52 - flutterB, flutterA * 0.6, 0.18 - flutterB * 0.5);

    // Legs stretch back in Superman or swing right leg across seat in Nac-Nac
    this.leftLegGroup.rotation.x = this.superBlend * 1.25;
    this.leftLegGroup.rotation.z = -this.nacBlend * 0.2;
    this.rightLegGroup.rotation.x = this.superBlend * 1.28 + this.nacBlend * 0.55;
    this.rightLegGroup.rotation.z = this.nacBlend * 0.95;

    // Left arm reaches slightly back in Superman, normal bar grip otherwise
    this.leftArmGroup.rotation.x = -this.superBlend * 0.72;

    // Aim right pistol arm cleanly toward aimed 3D world point
    this.pistolRecoil = Math.max(0, this.pistolRecoil - dt * 9.5);
    this.rightArmPivot.updateWorldMatrix(true, false);
    const localTarget = this.torsoGroup.worldToLocal(aimWorldTarget.clone());
    const pivotPos = this.rightArmPivot.position;
    const dir = localTarget.sub(pivotPos).normalize();

    const aimYaw = Math.atan2(-dir.x, -dir.z);
    const horizDist = Math.hypot(dir.x, dir.z) || 0.001;
    const aimPitch = Math.atan2(dir.y, horizDist);

    const clampedYaw = THREE.MathUtils.clamp(aimYaw, -1.35, 1.35);
    const clampedPitch = THREE.MathUtils.clamp(aimPitch, -1.15, 1.25);

    this.rightArmPivot.rotation.set(
      clampedPitch + this.pistolRecoil * 0.28,
      clampedYaw,
      0,
      'YXZ'
    );
  }

  setFirstPersonView(active: boolean): void {
    this.headGroup.visible = !active;
    this.chestMesh.visible = !active;
    this.packMesh.visible = !active;
    this.bandanaMesh.visible = !active;
    this.scarfTailA.visible = !active;
    this.scarfTailB.visible = !active;
    this.pelvisMesh.visible = !active;
    this.leftArmGroup.visible = !active;
  }

  getMuzzleWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.pistolMuzzleAnchor.updateWorldMatrix(true, false);
    return this.pistolMuzzleAnchor.getWorldPosition(out);
  }

  getHelmetCameraPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    this.helmetCamAnchor.updateWorldMatrix(true, false);
    this.helmetCamAnchor.getWorldPosition(outPos);
    this.root.getWorldQuaternion(outQuat);
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
