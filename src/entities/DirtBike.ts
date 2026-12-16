import * as THREE from 'three';

export type RiderStuntPose = 'none' | 'nacnac' | 'superman';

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

  // Materials for cleanup
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];

  constructor() {
    this.buildBike();
    this.buildRider();
  }

  private addMat(m: THREE.Material): THREE.Material {
    this.materials.push(m);
    return m;
  }

  private addGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private buildBike(): void {
    const plasticOrange = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd95620, roughness: 0.34, metalness: 0.08 })
    );
    const frameDark = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x202124, roughness: 0.52, metalness: 0.72 })
    );
    const chromeMetal = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd4d8de, roughness: 0.22, metalness: 0.92 })
    );
    const goldAnodized = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xd69e36, roughness: 0.28, metalness: 0.85 })
    );
    const tireRubber = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.92, metalness: 0.04 })
    );
    const seatVinyl = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x262220, roughness: 0.78, metalness: 0.04 })
    );
    const creamNumber = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xf0e8da, roughness: 0.48, metalness: 0.05 })
    );

    this.root.add(this.chassisGroup);

    // Bike faces -Z forward in local space
    // Main frame cradle & tank/shroud assembly
    const frameSpine = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.24, 1.05)), frameDark);
    frameSpine.position.set(0, 0.72, -0.05);
    frameSpine.castShadow = true;

    const engineBlock = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.30, 0.32, 0.38)), chromeMetal);
    engineBlock.position.set(0, 0.48, -0.04);
    engineBlock.castShadow = true;

    const bashPlate = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.26, 0.06, 0.48)), chromeMetal);
    bashPlate.position.set(0, 0.30, -0.06);

    const fuelTank = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.34, 0.24, 0.52)), plasticOrange);
    fuelTank.position.set(0, 0.88, -0.26);
    fuelTank.rotation.x = 0.22;
    fuelTank.castShadow = true;

    const seat = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.14, 0.68)), seatVinyl);
    seat.position.set(0, 0.86, 0.24);
    seat.rotation.x = -0.09;
    seat.castShadow = true;

    const rearFender = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.07, 0.58)), plasticOrange);
    rearFender.position.set(0, 0.89, 0.74);
    rearFender.rotation.x = 0.24;
    rearFender.castShadow = true;

    // Side number plates
    const sidePlateGeo = this.addGeo(new THREE.BoxGeometry(0.32, 0.20, 0.42));
    const sidePlates = new THREE.Mesh(sidePlateGeo, creamNumber);
    sidePlates.position.set(0, 0.78, 0.46);

    // Exhaust header + muffler on right side
    const muffler = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.055, 0.05, 0.54, 10)), chromeMetal);
    muffler.rotation.x = Math.PI * 0.5 - 0.18;
    muffler.position.set(0.18, 0.74, 0.56);
    muffler.castShadow = true;
    this.exhaustAnchor.position.set(0.18, 0.79, 0.86);
    this.chassisGroup.add(this.exhaustAnchor);

    // Footpegs
    const pegs = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.025, 0.025, 0.54, 6)), frameDark);
    pegs.rotation.z = Math.PI * 0.5;
    pegs.position.set(0, 0.36, 0.10);

    this.chassisGroup.add(
      frameSpine,
      engineBlock,
      bashPlate,
      fuelTank,
      seat,
      rearFender,
      sidePlates,
      muffler,
      pegs
    );

    // Steering assembly (forks + handlebars + front fender)
    this.steeringGroup.position.set(0, 0.94, -0.48);
    this.steeringGroup.rotation.x = 0.38; // rake angle (~22 deg)
    this.chassisGroup.add(this.steeringGroup);

    const forkUpperGeo = this.addGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.52, 8));
    const forkUL = new THREE.Mesh(forkUpperGeo, goldAnodized);
    forkUL.position.set(-0.12, -0.18, 0);
    const forkUR = new THREE.Mesh(forkUpperGeo, goldAnodized);
    forkUR.position.set(0.12, -0.18, 0);

    // Front number plate & high motocross fender
    const frontPlate = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.24, 0.24, 0.08)), creamNumber);
    frontPlate.position.set(0, 0.06, -0.07);
    const frontFender = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.20, 0.05, 0.54)), plasticOrange);
    frontFender.position.set(0, -0.16, -0.22);
    frontFender.rotation.x = -0.25;
    frontFender.castShadow = true;

    // Handlebars + grips + handguards
    const barCenter = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.76, 8)), chromeMetal);
    barCenter.rotation.z = Math.PI * 0.5;
    barCenter.position.set(0, 0.16, 0.02);

    const gripGeo = this.addGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.15, 8));
    const gripL = new THREE.Mesh(gripGeo, tireRubber);
    gripL.rotation.z = Math.PI * 0.5;
    gripL.position.set(-0.33, 0.16, 0.02);
    const gripR = new THREE.Mesh(gripGeo, tireRubber);
    gripR.rotation.z = Math.PI * 0.5;
    gripR.position.set(0.33, 0.16, 0.02);

    const pad = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.22, 8)), plasticOrange);
    pad.rotation.z = Math.PI * 0.5;
    pad.position.set(0, 0.16, 0.02);

    this.steeringGroup.add(forkUL, forkUR, frontPlate, frontFender, barCenter, gripL, gripR, pad);

    // Front fork lowers + front wheel
    this.frontForkLower.position.set(0, -0.58, 0);
    this.steeringGroup.add(this.frontForkLower);

    const forkLowerGeo = this.addGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.42, 8));
    const forkLL = new THREE.Mesh(forkLowerGeo, chromeMetal);
    forkLL.position.set(-0.12, 0.12, 0);
    const forkLR = new THREE.Mesh(forkLowerGeo, chromeMetal);
    forkLR.position.set(0.12, 0.12, 0);
    this.frontForkLower.add(forkLL, forkLR);

    this.buildWheel(this.frontWheel, 0.34, 0.085, tireRubber, chromeMetal);
    this.frontWheel.position.set(0, -0.05, 0);
    this.frontForkLower.add(this.frontWheel);

    // Rear swingarm + rear wheel
    this.rearSwingarm.position.set(0, 0.44, 0.14);
    this.chassisGroup.add(this.rearSwingarm);

    const swingBeamGeo = this.addGeo(new THREE.BoxGeometry(0.05, 0.08, 0.62));
    const swingL = new THREE.Mesh(swingBeamGeo, chromeMetal);
    swingL.position.set(-0.13, -0.04, 0.30);
    const swingR = new THREE.Mesh(swingBeamGeo, chromeMetal);
    swingR.position.set(0.13, -0.04, 0.30);
    this.rearSwingarm.add(swingL, swingR);

    this.buildWheel(this.rearWheel, 0.33, 0.115, tireRubber, chromeMetal);
    this.rearWheel.position.set(0, -0.06, 0.60);
    this.rearSwingarm.add(this.rearWheel);
  }

  private buildWheel(
    target: THREE.Group,
    radius: number,
    width: number,
    tireMat: THREE.Material,
    rimMat: THREE.Material
  ): void {
    const tire = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius - width * 0.45, width * 0.48, 10, 22)),
      tireMat
    );
    tire.rotation.y = Math.PI * 0.5;
    tire.castShadow = true;

    const rim = new THREE.Mesh(
      this.addGeo(new THREE.TorusGeometry(radius - width * 0.85, 0.022, 6, 18)),
      rimMat
    );
    rim.rotation.y = Math.PI * 0.5;

    const hub = new THREE.Mesh(
      this.addGeo(new THREE.CylinderGeometry(0.055, 0.055, width * 1.15, 8)),
      rimMat
    );
    hub.rotation.z = Math.PI * 0.5;

    // Cross spokes so wheel spin reads vividly
    const spokeGeo = this.addGeo(new THREE.BoxGeometry(0.012, radius * 1.55, 0.015));
    for (let i = 0; i < 4; i++) {
      const sp = new THREE.Mesh(spokeGeo, rimMat);
      sp.rotation.x = (i * Math.PI) / 4;
      target.add(sp);
    }

    target.add(tire, rim, hub);
  }

  private chestMesh!: THREE.Mesh;
  private bandanaMesh!: THREE.Mesh;
  private pelvisMesh!: THREE.Mesh;

  private buildRider(): void {
    const jacketLeather = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x5c3621, roughness: 0.78, metalness: 0.06 })
    );
    const denimPants = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x2c3440, roughness: 0.86, metalness: 0.02 })
    );
    const bootDark = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x1a1513, roughness: 0.65, metalness: 0.1 })
    );
    const scarfCrimson = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xb82e21, roughness: 0.82 })
    );
    const helmetShell = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0xf2ebe0, roughness: 0.30, metalness: 0.14 })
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
      new THREE.MeshStandardMaterial({ color: 0x241d19, roughness: 0.75 })
    );
    const gunSteel = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x383c42, roughness: 0.25, metalness: 0.92 })
    );
    const gunGrip = this.addMat(
      new THREE.MeshStandardMaterial({ color: 0x6e3b1e, roughness: 0.7 })
    );

    this.riderGroup.position.set(0, 0.92, 0.18);
    this.chassisGroup.add(this.riderGroup);

    // Pelvis
    this.pelvisMesh = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.30, 0.16, 0.24)), denimPants);
    this.pelvisMesh.castShadow = true;
    this.riderGroup.add(this.pelvisMesh);

    // Torso
    this.torsoGroup.position.set(0, 0.06, -0.02);
    this.torsoGroup.rotation.x = 0.28; // aggressive forward attack stance
    this.riderGroup.add(this.torsoGroup);

    this.chestMesh = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.34, 0.44, 0.22)), jacketLeather);
    this.chestMesh.position.set(0, 0.24, 0);
    this.chestMesh.castShadow = true;

    this.bandanaMesh = new THREE.Mesh(this.addGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.10, 8)), scarfCrimson);
    this.bandanaMesh.position.set(0, 0.48, -0.01);

    this.torsoGroup.add(this.chestMesh, this.bandanaMesh);

    // Head + Motocross Helmet + Visor + Goggles
    this.headGroup.position.set(0, 0.59, -0.02);
    this.headGroup.rotation.x = -0.22;
    this.torsoGroup.add(this.headGroup);

    const helmet = new THREE.Mesh(this.addGeo(new THREE.SphereGeometry(0.15, 14, 12)), helmetShell);
    helmet.scale.set(0.92, 1.0, 1.12);
    helmet.castShadow = true;

    const visor = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.20, 0.04, 0.16)), helmetShell);
    visor.position.set(0, 0.10, -0.15);
    visor.rotation.x = 0.16;

    const chinGuard = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.10, 0.14)), helmetShell);
    chinGuard.position.set(0, -0.06, -0.14);

    const goggles = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.22, 0.075, 0.06)), goggleGold);
    goggles.position.set(0, 0.02, -0.145);

    this.headGroup.add(helmet, visor, chinGuard, goggles);

    // Helmet 1st-person camera eye anchor slightly in front of goggles
    this.helmetCamAnchor.position.set(0, 0.04, -0.18);
    this.headGroup.add(this.helmetCamAnchor);

    // Left Arm (grips left handlebar or reaches seat during Superman)
    this.leftArmGroup.position.set(-0.20, 0.40, -0.02);
    this.torsoGroup.add(this.leftArmGroup);
    const armMeshL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.09, 0.09, 0.48)), jacketLeather);
    armMeshL.position.set(-0.04, -0.06, -0.24);
    armMeshL.rotation.x = 0.28;
    armMeshL.castShadow = true;
    const gloveL = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.08, 0.08, 0.10)), gloveMat);
    gloveL.position.set(-0.04, -0.13, -0.46);
    this.leftArmGroup.add(armMeshL, gloveL);

    // Right Arm + Heavy Desert Pistol (rotates freely to aim at mouse crosshair)
    this.rightArmPivot.position.set(0.21, 0.40, -0.03);
    this.torsoGroup.add(this.rightArmPivot);

    const armMeshR = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.09, 0.09, 0.44)), jacketLeather);
    armMeshR.position.set(0.02, -0.01, -0.22);
    armMeshR.castShadow = true;
    const gloveR = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.085, 0.085, 0.10)), gloveMat);
    gloveR.position.set(0.02, -0.01, -0.45);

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

    // Legs & Boots
    const buildLeg = (side: -1 | 1, group: THREE.Group) => {
      group.position.set(side * 0.14, -0.02, 0.0);
      this.riderGroup.add(group);
      const thigh = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.12, 0.34, 0.13)), denimPants);
      thigh.position.set(side * 0.02, -0.14, -0.10);
      thigh.rotation.x = -0.68;
      thigh.castShadow = true;
      const shin = new THREE.Mesh(this.addGeo(new THREE.BoxGeometry(0.11, 0.36, 0.12)), bootDark);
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
    aimWorldTarget: THREE.Vector3
  ): void {
    // Spin wheels proportionally to linear ground speed
    const angularVel = speed / 0.33;
    this.wheelAngle = (this.wheelAngle - angularVel * dt) % (Math.PI * 2);
    this.frontWheel.rotation.x = this.wheelAngle;
    this.rearWheel.rotation.x = this.wheelAngle;

    // Steering & suspension compression
    this.steeringGroup.rotation.y = -steerVisual * 0.35;
    this.frontForkLower.position.y = -0.58 + frontComp * 0.16;
    this.rearSwingarm.rotation.x = -rearComp * 0.24;

    // Smoothly blend stunt limb poses
    const targetNac = stuntPose === 'nacnac' ? 1 : 0;
    const targetSup = stuntPose === 'superman' ? 1 : 0;
    const blendRate = Math.min(1, dt * 11.0);
    this.nacBlend += (targetNac - this.nacBlend) * blendRate;
    this.superBlend += (targetSup - this.superBlend) * blendRate;

    // Rider body dynamics
    this.riderGroup.position.set(0, 0.92 + this.superBlend * 0.14, 0.18 + this.superBlend * 0.65);
    this.torsoGroup.rotation.x = 0.28 + this.superBlend * 0.95;
    this.torsoGroup.rotation.z = -steerVisual * 0.16 + this.nacBlend * 0.22;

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

    // Compute local yaw/pitch pointing -Z toward dir
    const aimYaw = Math.atan2(-dir.x, -dir.z);
    const horizDist = Math.hypot(dir.x, dir.z) || 0.001;
    const aimPitch = Math.atan2(dir.y, horizDist);

    // Clamp yaw slightly so arm stays anatomically plausible while maintaining wide firing arc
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
    this.bandanaMesh.visible = !active;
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
  }
}
