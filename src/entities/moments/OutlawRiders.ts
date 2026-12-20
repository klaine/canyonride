import * as THREE from 'three';
import { SeededRandom } from '../../core/SeededRandom';
import { createPathSample, createSurfaceQuery } from '../../world/CanyonPath';
import type { Stretch } from '../../world/RunLayout';
import type { BikePhysics } from '../BikePhysics';
import type { OutlawBike } from '../DirtBike';
import type { EncounterManager } from '../EncounterManager';
import type { ShootableTarget } from '../PistolCombat';
import type { Moment, MomentStage } from './Moment';

const GRAVITY = 23.5;
const MAX_SPEED = 41;
/** They give up this far past the end of their stretch (m). */
const PURSUIT = 170;
/** Metres past the open stage an outlaw may ride before it is retired. */
const STAGE_GRACE = 12;
/** A tail rider's stretch keeps this much plain trail past its end (TailTriggers.ts) for it to brake in. */
const TAIL_GRACE = 50;
/** Dynamite: seconds in the air, seconds until it goes off, and how far the blast reaches (m). */
const THROW_FLIGHT = 0.6;
const FUSE = 1.05;
const BLAST_RADIUS = 3.3;

interface Outlaw {
  bike: OutlawBike;
  state: 'waiting' | 'riding' | 'down' | 'gone';
  side: -1 | 1;
  /** How far ahead of the player this one likes to ride (m). */
  hold: number;
  s: number;
  d: number;
  y: number;
  vy: number;
  speed: number;
  heading: number;
  tumble: number;
  throwIn: number;
  ramIn: number;
  bumpCooldown: number;
  hp: number;
  head: ShootableTarget;
  body: ShootableTarget;
}

interface Stick {
  mesh: THREE.Group;
  age: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  s: number;
  d: number;
  target: ShootableTarget;
  detonated: boolean;
}

export interface OutlawRidersOptions {
  /**
   * A tail rider between set pieces: it rides alongside and rams instead of riding ahead and throwing, and drops
   * back once the rider passes the stretch's end, `giveUpAfter` seconds have gone by, or the rider is respawning.
   */
  tail?: { giveUpAfter: number };
}

/** Outlaws on bikes come past, lean on the rider, then ride ahead tossing dynamite over their shoulders. */
export class OutlawRiders implements Moment {
  readonly group = new THREE.Group();
  private readonly stretch: Stretch;
  private readonly stage: MomentStage;
  private readonly encounters: () => EncounterManager;
  private readonly rng: SeededRandom;
  private readonly outlaws: Outlaw[];
  private readonly sticks: Stick[] = [];
  private readonly stickGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.5, 8);
  private readonly stickMat = new THREE.MeshStandardMaterial({ color: 0xb3261a, roughness: 0.7 });
  private readonly sparkGeo = new THREE.SphereGeometry(0.09, 8, 6);
  private readonly sparkMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 3.4, 1) });
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  // Per-frame path lookups for every outlaw: `rideSample` is read after `pose` fills `poseSample`
  private readonly rideSample = createPathSample();
  private readonly poseSample = createPathSample();
  private readonly surface = createSurfaceQuery();
  private started = false;
  private finished = false;
  private clearBonusPaid = false;
  private clock = 0;
  private dustIn = 0;
  private nextStickId = -500;
  private readonly tail: OutlawRidersOptions['tail'] | null;
  /** Tail rider only: it has given up and is dropping back for good. */
  private gaveUp = false;

  constructor(stretch: Stretch, stage: MomentStage, bikes: OutlawBike[], encounters: () => EncounterManager, options: OutlawRidersOptions = {}) {
    this.stretch = stretch;
    this.stage = stage;
    this.encounters = encounters;
    this.tail = options.tail ?? null;
    this.rng = new SeededRandom(this.tail ? `${stage.path.seed}-tail-${Math.round(stretch.sStart)}` : `${stage.path.seed}-outlaws`);
    this.outlaws = bikes.map((bike, i) => {
      this.group.add(bike.root);
      const target = (kind: ShootableTarget['kind'], radius: number): ShootableTarget => ({
        id: -100 - i,
        kind,
        worldPos: new THREE.Vector3(),
        radius,
        active: false,
      });
      return {
        bike,
        state: 'waiting',
        side: (i % 2 === 0) !== (this.tail !== null && this.rng.chance(0.5)) ? 1 : -1,
        hold: this.tail ? 0 : 23 + i * 8,
        s: 0,
        d: 0,
        y: 0,
        vy: 0,
        speed: 0,
        heading: 0,
        tumble: 0,
        throwIn: 0,
        ramIn: 0,
        bumpCooldown: 0,
        hp: 2,
        head: target('bandit_head', 0.5),
        body: target('bandit_body', 0.85),
      };
    });
  }

  reset(): void {
    this.started = false;
    this.finished = false;
    this.clearBonusPaid = false;
    this.gaveUp = false;
    this.clock = 0;
    for (const o of this.outlaws) {
      this.retire(o);
      o.state = 'waiting';
    }
    for (const stick of this.sticks.splice(0)) {
      stick.target.active = false;
      this.encounters().removeExternalTarget(stick.target);
      this.group.remove(stick.mesh);
    }
  }

  update(dt: number, _time: number, rider: BikePhysics): void {
    const { sStart, sEnd } = this.stretch;
    if (this.finished) return;
    if (!this.started) {
      if (rider.branch !== 'main' || rider.s < sStart || rider.s > sEnd - 80) return;
      if (this.tail && rider.isRespawning) return;
      this.started = true;
      this.outlaws.forEach((o, i) => this.spawn(o, rider, (this.tail ? 32 : 24) + i * 11));
      if (this.tail) this.stage.hooks.announce('TAIL RIDER', 'SHAKE HIM OFF');
    }
    this.clock += dt;
    this.dustIn -= dt;
    const puff = this.dustIn <= 0;
    if (puff) this.dustIn = 0.16;

    const { path } = this.stage;
    if (this.tail && !this.gaveUp && (rider.s > sEnd || this.clock > this.tail.giveUpAfter || rider.isRespawning || rider.branch !== 'main')) {
      this.gaveUp = true;
      // A respawn moves the rider back past it, so it just slips away while the screen is busy
      if (rider.isRespawning) for (const o of this.outlaws) if (o.state === 'riding') this.retire(o);
      if (this.outlaws.some((o) => o.state === 'riding')) this.stage.hooks.bonus('SHOOK OFF THE TAIL', 300);
    }
    const leaving = this.tail
      ? this.gaveUp
      : (path.isCircuit ? path.wrapDelta(rider.s, sEnd) > PURSUIT : rider.s > sEnd + PURSUIT) || rider.branch !== 'main';
    for (const o of this.outlaws) {
      if (o.state === 'riding') this.ride(o, dt, rider, leaving, puff);
      else if (o.state === 'down') this.crash(o, dt);
    }
    this.updateSticks(dt, rider);

    let allDown = true;
    let allGone = true;
    for (const o of this.outlaws) {
      if (o.hp > 0) allDown = false;
      if (o.state !== 'gone') allGone = false;
    }
    if (!this.clearBonusPaid && allDown && !this.tail) {
      this.clearBonusPaid = true;
      this.stage.hooks.bonus('OUTLAW RIDERS CLEARED', 500);
    }
    if (allGone && this.sticks.length === 0) {
      this.finished = true;
    }
  }

  private spawn(o: Outlaw, rider: BikePhysics, behind: number): void {
    const { path } = this.stage;
    o.state = 'riding';
    o.hp = 2;
    o.s = path.isCircuit ? path.wrapS(rider.s - behind) : Math.max(4, rider.s - behind);
    o.d = path.safeLine(o.s, rider.lap);
    o.y = path.getSurfaceInfo(o.s, o.d, undefined, 'main').groundY;
    o.vy = 0;
    o.speed = Math.min(MAX_SPEED, rider.speed + 9);
    o.heading = 0;
    o.tumble = 0;
    o.bumpCooldown = 1;
    o.throwIn = this.rng.range(1.2, 2.8);
    o.ramIn = this.rng.range(0.3, 1.2);
    o.bike.root.visible = true;
    for (const t of [o.head, o.body]) {
      t.active = true;
      this.encounters().addExternalTarget(t, (headshot, airborne, blast) => this.shot(o, headshot, airborne, blast));
    }
  }

  private retire(o: Outlaw): void {
    if (o.state !== 'waiting' && o.state !== 'gone') {
      for (const t of [o.head, o.body]) {
        t.active = false;
        this.encounters().removeExternalTarget(t);
      }
    }
    o.state = 'gone';
    o.bike.root.visible = false;
  }

  /** `blast`: caught in an explosion, which is as lethal as a headshot but scores as a plain takedown. */
  private shot(o: Outlaw, headshot: boolean, airborne: boolean, blast = false): void {
    if (o.state !== 'riding') return;
    const { hooks } = this.stage;
    o.hp -= headshot || blast ? 2 : 1;
    if (o.hp > 0) {
      o.speed *= 0.82;
      hooks.bonus('OUTLAW WINGED', 75);
      return;
    }
    o.state = 'down';
    o.vy = 5.5;
    o.head.active = false;
    o.body.active = false;
    const enc = this.encounters();
    enc.banditsEliminated++;
    enc.bumpCombo(1);
    const label = airborne
      ? headshot
        ? 'AIRBORNE RIDER HEADSHOT'
        : 'AIRBORNE RIDER DOWN'
      : headshot
        ? 'RIDER HEADSHOT'
        : 'RIDER DOWN';
    hooks.bonus(label, (headshot ? 550 : 400) + (airborne ? 200 : 0));
  }

  private ride(o: Outlaw, dt: number, rider: BikePhysics, leaving: boolean, puff: boolean): void {
    const { path, hooks } = this.stage;
    const gap = path.wrapDelta(o.s, rider.s);
    const passing = gap < 7;
    const wantGap = leaving ? (this.tail ? -120 : 160) : o.hold + Math.sin(this.clock * 0.8 + o.side) * 4;
    // Sweep past briskly, then match the rider's pace from up ahead (a tail rider sits on the brakes to drop back)
    const want = rider.speed + THREE.MathUtils.clamp((wantGap - gap) * 1.1, this.tail && leaving ? -30 : -10, passing ? 8 : 12);
    o.speed += THREE.MathUtils.clamp(want - o.speed, -26 * dt, 24 * dt);
    o.speed = THREE.MathUtils.clamp(o.speed, 8, MAX_SPEED);

    const ps = path.samplePathInto(o.s, 'main', this.rideSample);
    let hazardNear = false;
    for (const h of path.layout.hazards) {
      if (Math.abs(path.wrapDelta(h.s, o.s)) < h.length / 2 + 16) {
        hazardNear = true;
        break;
      }
    }
    let lane = path.safeLine(path.advanceS(o.s, (o.speed * 0.25) / (ps.arcScale ?? 1)), rider.lap) + o.side * (hazardNear ? 0 : 1.6);
    if (passing && gap > -9) {
      // Alongside: hold a bike's width away, then swing in for a shove
      o.ramIn -= dt;
      const ramming = !rider.assist && !(this.tail && leaving) && o.ramIn < 0 && o.ramIn > -0.6;
      lane = rider.d + o.side * (ramming ? 0.3 : 2.1);
      if (o.ramIn < -1.3) o.ramIn = this.rng.range(0.5, 1.2);
    }
    const reach = ps.halfWidth - 1.15;
    lane = THREE.MathUtils.clamp(lane, -reach, reach);
    const sideways = THREE.MathUtils.clamp((lane - o.d) * 4, -6.5, 6.5);
    o.d += sideways * dt;
    const dsOut = (o.speed * dt) / path.arcScaleAt(o.s, 'main');
    o.s = path.isCircuit ? path.wrapS(o.s + dsOut) : Math.min(path.totalLength - 4, o.s + dsOut);
    o.heading += (Math.atan2(sideways, o.speed) - o.heading) * Math.min(1, dt * 9);

    const surf = path.getSurfaceInfoInto(o.s, o.d, o.y, 'main', this.surface);
    o.vy -= GRAVITY * dt;
    o.y += o.vy * dt;
    const grounded = o.y <= surf.groundY + 0.02;
    if (grounded) {
      o.y = surf.groundY;
      o.vy = o.speed * surf.slopeTan;
      if (puff && Math.abs(gap) < 90) hooks.dust(path.toWorld(o.s - 1, o.d, surf.groundY), 0.45);
    }

    o.bumpCooldown -= dt;
    const side = rider.d - o.d;
    if (
      o.bumpCooldown <= 0 &&
      !rider.isRespawning &&
      !(this.tail && leaving) &&
      Math.abs(gap) < 1.9 &&
      Math.abs(side) < 0.95 &&
      Math.abs(rider.y - o.y) < 1
    ) {
      o.bumpCooldown = 1.3;
      const away = Math.sign(side) || 1;
      rider.knock(5, away * 4.5, 0.95);
      o.d -= away * 0.5;
      hooks.shake(0.3);
      hooks.thud(0.7);
      hooks.hurt();
    }

    o.throwIn -= dt;
    // The stage is a hazard-free straight; past its end outlaws stop throwing and are retired shortly after
    const pastStage = this.stage.path.wrapDelta(o.s, this.stretch.sEnd);
    if (!this.tail && o.throwIn <= 0 && !leaving && pastStage < 0 && gap > 13 && gap < 42 && !rider.isRespawning) {
      o.throwIn = this.rng.range(2.4, 3.6);
      this.throwDynamite(o, rider);
    }

    const lean = THREE.MathUtils.clamp(-sideways * 0.05 - ps.curvature * o.speed * o.speed * 0.016, -0.6, 0.6);
    this.pose(o, Math.atan(surf.slopeTan) * (grounded ? 1 : 0.4), lean, dt);
    const { x, y, z } = o.bike.root.position;
    o.head.worldPos.set(x, y + 1.62, z);
    o.body.worldPos.set(x, y + 1.05, z);
    // Out of sight ahead, or hopelessly left behind
    if ((leaving && gap > 130) || gap < -70 || pastStage > (this.tail ? TAIL_GRACE : STAGE_GRACE)) this.retire(o);
  }

  private pose(o: Outlaw, pitch: number, roll: number, dt: number): void {
    const ps = this.stage.path.samplePathInto(o.s, 'main', this.poseSample);
    const { root, frontWheel, rearWheel } = o.bike;
    root.position.set(ps.trailPos.x + ps.right2D.x * o.d, o.y, ps.trailPos.z + ps.right2D.z * o.d);
    this.euler.set(pitch, Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z) - o.heading, roll);
    root.quaternion.setFromEuler(this.euler);
    frontWheel.rotation.x -= (o.speed / 0.33) * dt;
    rearWheel.rotation.x -= (o.speed / 0.33) * dt;
  }

  /** Shot off the bike: it cartwheels on and over the edge. */
  private crash(o: Outlaw, dt: number): void {
    const { path } = this.stage;
    o.tumble += dt;
    o.speed *= Math.exp(-0.9 * dt);
    const dsOut = (o.speed * dt) / path.arcScaleAt(o.s, 'main');
    o.s = path.isCircuit ? path.wrapS(o.s + dsOut) : Math.min(path.totalLength - 4, o.s + dsOut);
    o.d -= (path.samplePathInto(o.s, 'main', this.rideSample).wallSide || o.side) * 6.5 * dt;
    o.vy -= GRAVITY * dt;
    o.y += o.vy * dt;
    const surf = path.getSurfaceInfoInto(o.s, o.d, o.y, 'main', this.surface);
    if (surf.isOnLedge && o.y < surf.groundY) {
      o.y = surf.groundY;
      o.vy = Math.abs(o.vy) * 0.45;
    }
    this.pose(o, -o.tumble * 5, o.tumble * 3.2, dt);
    if (o.tumble > 3.5) this.retire(o);
  }

  private throwDynamite(o: Outlaw, rider: BikePhysics): void {
    const { path } = this.stage;
    const s = path.advanceS(rider.s, (rider.speed * FUSE) / path.arcScaleAt(rider.s, 'main') + this.rng.range(-1, 5));
    const ps = path.samplePath(s, 'main');
    if (ps.onBridge || (!path.isCircuit && s > path.totalLength - 60)) return;
    if (path.wrapDelta(s, this.stretch.sEnd) > 0) return;
    const reach = ps.halfWidth - 0.8;
    // Assist holds its own line, so never aim at it
    const line = path.safeLine(s, rider.lap);
    const aim = rider.assist ? line + (line > 0 ? -5 : 5) : rider.d + this.rng.range(-1.2, 1.2);
    const d = THREE.MathUtils.clamp(aim, -reach, reach);
    const to = path.toWorld(s, d, path.getSurfaceInfo(s, d, undefined, 'main').groundY + 0.12);
    const mesh = new THREE.Group();
    const body = new THREE.Mesh(this.stickGeo, this.stickMat);
    body.rotation.z = Math.PI / 2;
    body.castShadow = true;
    const spark = new THREE.Mesh(this.sparkGeo, this.sparkMat);
    spark.position.x = 0.3;
    mesh.add(body, spark);
    this.group.add(mesh);
    const from = o.bike.root.position.clone().setY(o.y + 1.5);
    const target: ShootableTarget = {
      id: this.nextStickId--,
      // A stick in flight is the most dangerous thing on the trail: auto-aim takes it over bandits (0.5)
      kind: 'bullseye',
      priority: 0.9,
      worldPos: from.clone(),
      radius: 0.68,
      active: true,
    };
    const stick: Stick = { mesh, age: 0, from, to, s, d, target, detonated: false };
    this.encounters().addExternalTarget(target, (_headshot, airborne) => this.shootStick(stick, airborne));
    this.sticks.push(stick);
  }

  /** Shooting a thrown stick mid-air detonates it early and can blast nearby Outlaw Riders off their bikes! */
  private shootStick(stick: Stick, airborne: boolean): void {
    if (stick.detonated) return;
    stick.detonated = true;
    stick.target.active = false;
    this.encounters().removeExternalTarget(stick.target);
    this.group.remove(stick.mesh);
    const idx = this.sticks.indexOf(stick);
    if (idx >= 0) this.sticks.splice(idx, 1);

    const pos = stick.mesh.position.clone();
    this.stage.hooks.explode(pos, stick.to.y - 0.12);
    this.encounters().bumpCombo(1);
    this.stage.hooks.bonus(airborne ? 'AIRBORNE DYNAMITE SHOT' : 'MID-AIR DYNAMITE', airborne ? 650 : 500);

    for (const o of this.outlaws) {
      if (o.state === 'riding' && o.bike.root.position.distanceTo(pos) < 12) {
        this.shot(o, false, airborne, true);
      }
    }
  }

  private updateSticks(dt: number, rider: BikePhysics): void {
    const { hooks } = this.stage;
    for (let i = this.sticks.length - 1; i >= 0; i--) {
      const stick = this.sticks[i];
      if (stick.detonated) continue;
      stick.age += dt;
      const t = Math.min(1, stick.age / THROW_FLIGHT);
      stick.mesh.position.lerpVectors(stick.from, stick.to, t);
      stick.mesh.position.y += Math.sin(t * Math.PI) * 2.2;
      stick.target.worldPos.copy(stick.mesh.position);
      stick.mesh.rotation.y = stick.age * 11 * (1 - t * 0.9);
      // The fuse sputters
      stick.mesh.children[1].scale.setScalar(0.7 + 0.9 * Math.abs(Math.sin(stick.age * 38)));
      if (stick.age < FUSE) continue;
      stick.detonated = true;
      stick.target.active = false;
      this.encounters().removeExternalTarget(stick.target);
      this.group.remove(stick.mesh);
      this.sticks.splice(i, 1);
      hooks.explode(stick.to, stick.to.y - 0.12);
      const side = rider.d - stick.d;
      if (
        rider.branch === 'main' &&
        !rider.assist &&
        !rider.isRespawning &&
        Math.hypot(this.stage.path.wrapDelta(rider.s, stick.s), side) < BLAST_RADIUS &&
        rider.y < stick.to.y + 2.5
      ) {
        rider.knock(12, (Math.sign(side) || 1) * 5, 0.72);
        hooks.hurt();
      }
    }
  }

  /** Telemetry only (allocates). */
  telemetry(): { sStart: number; sEnd: number; gaveUp: boolean; riders: Array<{ state: string; s: number; d: number; speed: number; hp: number }> } {
    return {
      sStart: this.stretch.sStart,
      sEnd: this.stretch.sEnd,
      gaveUp: this.gaveUp,
      riders: this.outlaws.map((o) => ({ state: o.state, s: Math.round(o.s * 10) / 10, d: Math.round(o.d * 100) / 100, speed: Math.round(o.speed * 10) / 10, hp: o.hp })),
    };
  }

  dispose(): void {
    this.reset();
    for (const o of this.outlaws) o.bike.dispose();
    this.stickGeo.dispose();
    this.stickMat.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
  }
}
