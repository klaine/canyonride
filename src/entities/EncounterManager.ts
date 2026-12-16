import * as THREE from 'three';
import { CanyonPath } from '../world/CanyonPath';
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

  banditsEliminated = 0;
  targetsHit = 0;
  totalTargetsAndBandits = 0;

  private nextId = 1;
  private readonly path: CanyonPath;
  private readonly tricks: TrickSystem;

  // Shared Geometries & Materials
  private readonly bullseyeGeo = new THREE.CylinderGeometry(0.85, 0.85, 0.14, 16);
  private readonly postGeo = new THREE.CylinderGeometry(0.08, 0.1, 2.8, 6);
  private readonly barrelGeo = new THREE.CylinderGeometry(0.52, 0.54, 1.38, 12);
  private readonly bulletGeo = new THREE.SphereGeometry(0.16, 6, 6);
  private readonly particleGeo = new THREE.DodecahedronGeometry(0.24, 0);

  private readonly bullseyeMat: THREE.MeshStandardMaterial;
  private readonly bullseyeCenterMat: THREE.MeshStandardMaterial;
  private readonly barrelMat: THREE.MeshStandardMaterial;
  private readonly postMat: THREE.MeshStandardMaterial;
  private readonly bulletMat = new THREE.MeshBasicMaterial({ color: 0xff4c24 });

  constructor(path: CanyonPath, uniforms: CanyonShaderUniforms, tricks: TrickSystem) {
    this.path = path;
    this.tricks = tricks;

    this.bullseyeGeo.rotateX(Math.PI * 0.5);

    this.bullseyeMat = new THREE.MeshStandardMaterial({
      color: 0xe63928,
      emissive: 0x3b0803,
      roughness: 0.45,
    });
    applyCanyonAerialHaze(this.bullseyeMat, uniforms, 'target-bullseye');

    this.bullseyeCenterMat = new THREE.MeshStandardMaterial({
      color: 0xf7eedc,
      emissive: 0x453b22,
      roughness: 0.4,
    });
    applyCanyonAerialHaze(this.bullseyeCenterMat, uniforms, 'target-center');

    this.barrelMat = new THREE.MeshStandardMaterial({
      color: 0xd9291c,
      emissive: 0x440802,
      roughness: 0.42,
      metalness: 0.35,
    });
    applyCanyonAerialHaze(this.barrelMat, uniforms, 'prop-barrel');

    this.postMat = new THREE.MeshStandardMaterial({
      color: 0x52341f,
      roughness: 0.88,
    });
    applyCanyonAerialHaze(this.postMat, uniforms, 'enc-post');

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
      // 1. Aerial Hanging Target for mid-jump / mid-drop shooting
      if (enc.hasAerialTarget) {
        const sTarget = enc.sCenter - this.path.rng.range(2, 8);
        const ps = this.path.samplePath(sTarget);
        const sideD = this.path.rng.chance(0.5) ? -ps.halfWidth * 0.72 : ps.halfWidth * 0.88;
        const heightOffset = this.path.rng.range(4.2, 6.8);
        this.spawnBullseye(sTarget, sideD, ps.ledgeY + heightOffset, true, ps);
      }

      // 2. Roadside Bullseye Targets
      for (let t = 0; t < enc.targetCount; t++) {
        const st = enc.sCenter + this.path.rng.range(-10, 14);
        const ps = this.path.samplePath(st);
        const side = t % 2 === 0 ? -1 : 1;
        const d = side * (ps.halfWidth * this.path.rng.range(0.68, 0.92));
        this.spawnBullseye(st, d, ps.ledgeY + 1.9, false, ps);
      }

      // 3. Explosive Red Fuel Barrels
      for (let b = 0; b < enc.barrelCount; b++) {
        const sb = enc.sCenter + this.path.rng.range(-5, 9);
        const ps = this.path.samplePath(sb);
        const d = this.path.rng.range(-ps.halfWidth * 0.68, ps.halfWidth * 0.68);
        this.spawnBarrel(sb, d, ps.ledgeY + 0.69, ps);
      }

      // 4. Armed Canyon Bandits
      for (let i = 0; i < enc.banditCount; i++) {
        const sb = enc.sCenter + (i - 0.5) * this.path.rng.range(5, 11);
        const ps = this.path.samplePath(sb);
        const onLeftPerch = this.path.rng.chance(0.55);
        const d = onLeftPerch
          ? -ps.halfWidth + this.path.rng.range(0.45, 1.35)
          : ps.halfWidth - this.path.rng.range(0.45, 1.35);
        this.spawnBandit(sb, d, ps.ledgeY, ps, { hatMat, coatMat, scarfMat, headMat, gunMat });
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

    const plate = new THREE.Mesh(this.bullseyeGeo, this.bullseyeMat);
    plate.castShadow = true;
    const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.17, 14), this.bullseyeCenterMat);
    inner.rotation.x = Math.PI * 0.5;
    const bull = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.20, 12), this.bullseyeMat);
    bull.rotation.x = Math.PI * 0.5;
    plate.add(inner, bull);
    g.add(plate);

    if (!isAerial) {
      const post = new THREE.Mesh(this.postGeo, this.postMat);
      post.position.set(0, -1.25, 0);
      post.castShadow = true;
      g.add(post);
    } else {
      // Overhead timber cable beam anchor visual
      const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 4.0, 5), this.postMat);
      cable.position.set(0, 2.2, 0);
      g.add(cable);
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

  spawnLandingDust(pos: THREE.Vector3, intensity = 1): void {
    const count = Math.round(6 + intensity * 7);
    this.spawnBurst(pos.clone().add(new THREE.Vector3(0, 0.25, 0)), count, 0xb86d3e, 4.2 + intensity * 2.5);
  }

  update(
    dt: number,
    time: number,
    playerS: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3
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

    // Update Particles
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
    this.postGeo.dispose();
    this.barrelGeo.dispose();
    this.bulletGeo.dispose();
    this.particleGeo.dispose();
    this.bullseyeMat.dispose();
    this.bullseyeCenterMat.dispose();
    this.barrelMat.dispose();
    this.postMat.dispose();
    this.bulletMat.dispose();
  }
}
