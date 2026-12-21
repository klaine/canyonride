import * as THREE from 'three';
import { SeededRandom } from '../../core/SeededRandom';
import type { CanyonPath } from '../../world/CanyonPath';
import type { Stretch } from '../../world/RunLayout';
import { computeStrataCoord, computeStrataFacies } from '../../world/StrataProfile';
import { sampleFormationColor, type StrataTexture } from '../../world/StrataTexture';
import type { BikePhysics } from '../BikePhysics';
import type { Moment, MomentStage } from './Moment';

const FALLING = 16;
const CHASING = 9;
const GRAVITY = 23.5;
const SPAWN_EVERY = 0.36;
/** Share of rocks that come down right on the rider's line. The rest cross clear ahead or behind. */
const ON_TARGET = 0.17;
/** How fast the slide comes down the trail behind the rider (m/s), and the most it may lag. */
const SLIDE_SPEED = 24.5;
const MAX_LAG = 42;
/** Rocks start this far past the trail's edge, where the cliff leans back (m). */
const START_INSIDE_CLIFF = 6;

interface Rock {
  alive: boolean;
  hit: boolean;
  bounced: boolean;
  s: number;
  d: number;
  y: number;
  vd: number;
  vy: number;
  radius: number;
  spin: number;
  spinRate: number;
  axis: THREE.Vector3;
}

/** The cliff lets go: rocks bound across the trail ahead while the slide itself comes down behind. */
export class Rockslide implements Moment {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly stretch: Stretch;
  private readonly stage: MomentStage;
  private readonly rng: SeededRandom;
  private readonly falling: Rock[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly color = new THREE.Color();
  private readonly chaserColorS = new Float32Array(CHASING).fill(-1e9);
  private started = false;
  private done = false;
  private hitPlayer = false;
  private untilSpawn = 0;
  private front = 0;
  private swallowCooldown = 0;

  constructor(
    stretch: Stretch,
    stage: MomentStage,
    boulder: THREE.BufferGeometry,
    material: THREE.Material,
    private readonly strata: StrataTexture
  ) {
    this.stretch = stretch;
    this.stage = stage;
    this.rng = new SeededRandom(`${stage.path.seed}-rockslide`);
    this.geo = createRockGeometry(boulder);
    this.mesh = new THREE.InstancedMesh(this.geo, material, FALLING + CHASING);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    // Pre-populate per-instance biome stone colors so instanceColor is allocated before first shader compile
    const midPs = stage.path.samplePath((stretch.sStart + stretch.sEnd) * 0.5, 'main');
    for (let i = 0; i < FALLING + CHASING; i++) {
      this.colorInstance(
        i,
        midPs.trailPos.x,
        midPs.ledgeY + 12 + (i % 4) * 5,
        midPs.trailPos.z,
        (i * 0.6180339887) % 1
      );
    }
    this.group.add(this.mesh);
    for (let i = 0; i < FALLING; i++) {
      this.falling.push({
        alive: false, hit: false, bounced: false, s: 0, d: 0, y: 0, vd: 0, vy: 0, radius: 1, spin: 0, spinRate: 0,
        axis: new THREE.Vector3(1, 0, 0),
      });
    }
    this.reset();
  }

  reset(): void {
    this.started = false;
    this.done = false;
    this.hitPlayer = false;
    this.untilSpawn = 0;
    this.swallowCooldown = 0;
    this.chaserColorS.fill(-1e9);
    for (const rock of this.falling) rock.alive = false;
    this.group.visible = false;
  }

  update(dt: number, time: number, rider: BikePhysics): void {
    const { hooks } = this.stage;
    const { sStart, sEnd } = this.stretch;
    if (!this.started) {
      if (this.done || rider.branch !== 'main' || rider.s < sStart || rider.s > sEnd - 60) return;
      this.started = true;
      this.group.visible = true;
      this.front = rider.s - 34;
      hooks.shake(0.6);
      hooks.thud(1);
    }

    const riding = rider.s < sEnd;
    if (riding) {
      hooks.tremor(0.3);
      hooks.rumble(0.9);
      if (!rider.isRespawning) {
        this.untilSpawn -= dt;
        if (this.untilSpawn <= 0) {
          this.untilSpawn = SPAWN_EVERY * this.rng.range(0.7, 1.3);
          this.dropRock(rider);
        }
        // Rock doesn't roll uphill: on a climb there's only what comes off the cliff
        if (!this.stage.path.climbs) this.chase(dt, rider);
      }
    } else if (!this.done) {
      this.done = true;
      hooks.rumble(0);
      hooks.bonus(this.hitPlayer ? 'SURVIVED THE ROCKSLIDE' : 'OUTRAN THE ROCKSLIDE', this.hitPlayer ? 200 : 500);
    }

    let moving = false;
    for (let i = 0; i < FALLING; i++) {
      const rock = this.falling[i];
      if (rock.alive) {
        moving = true;
        this.stepRock(rock, dt, rider);
      }
      this.setInstance(i, rock.alive ? rock : null);
    }
    for (let i = 0; i < CHASING; i++) this.setChaser(i, time, riding && !this.stage.path.climbs);
    this.mesh.instanceMatrix.needsUpdate = true;
    if (!riding && !moving) {
      this.started = false;
      this.group.visible = false;
    }
  }

  private wallAt(s: number): -1 | 1 {
    return this.stage.path.samplePath(s, 'main').wallSide || -1;
  }

  private colorInstance(index: number, wx: number, wy: number, wz: number, variant: number): void {
    sampleBiomeRockColor(this.stage.path, this.strata, wx, wy, wz, variant, this.color);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private dropRock(rider: BikePhysics): void {
    const idx = this.falling.findIndex((r) => !r.alive);
    if (idx < 0) return;
    const rock = this.falling[idx];
    const { path } = this.stage;
    const onTarget = !rider.assist && this.rng.chance(ON_TARGET);
    const miss = onTarget ? this.rng.range(-2.5, 2.5) : this.rng.range(10, 20) * (this.rng.chance(0.75) ? 1 : -1);
    const bounding = this.rng.range(7.2, 9.4);
    // Where the rider will be by the time this rock has bounded across to their line
    const here = path.samplePath(rider.s, 'main');
    const crossing = (here.halfWidth + START_INSIDE_CLIFF - this.wallAt(rider.s) * rider.d) / bounding;
    const ahead = (rider.speed * crossing) / (here.arcScale ?? 1);
    const s = path.isCircuit
      ? path.wrapS(rider.s + ahead + miss)
      : Math.min(this.stretch.sEnd + 10, rider.s + ahead + miss);
    const ps = path.samplePath(s, 'main');
    const wall = this.wallAt(s);
    rock.alive = true;
    rock.hit = false;
    rock.bounced = false;
    rock.s = s;
    rock.d = wall * (ps.halfWidth + START_INSIDE_CLIFF);
    rock.y = ps.ledgeY + this.rng.range(16, 20);
    rock.vd = -wall * bounding;
    rock.vy = -2;
    rock.radius = this.rng.range(0.5, 1.15);
    rock.spin = this.rng.range(0, 6);
    rock.spinRate = this.rng.range(5, 9);
    rock.axis.copy(ps.tangent2D).multiplyScalar(wall);
    this.colorInstance(
      idx,
      ps.trailPos.x + ps.right2D.x * rock.d,
      rock.y,
      ps.trailPos.z + ps.right2D.z * rock.d,
      this.rng.next()
    );
  }

  private stepRock(rock: Rock, dt: number, rider: BikePhysics): void {
    const { path, hooks } = this.stage;
    const ps = path.samplePath(rock.s, 'main');
    rock.vy -= GRAVITY * dt;
    rock.y += rock.vy * dt;
    rock.d += rock.vd * dt;
    rock.spin += rock.spinRate * dt;
    const surf = path.getSurfaceInfo(rock.s, rock.d, rock.y, 'main');
    const floor = (surf.isOnLedge ? surf.groundY : ps.ledgeY) + rock.radius * 0.75;
    if (rock.y < floor && Math.abs(rock.d) < ps.halfWidth + 0.3) {
      rock.y = floor;
      rock.vy = Math.max(2.6, -rock.vy * 0.36);
      const away = Math.abs(path.wrapDelta(rock.s, rider.s));
      if (away < 70) {
        hooks.dust(path.toWorld(rock.s, rock.d, floor - rock.radius * 0.75), rock.bounced ? 0.5 : 1 + rock.radius);
        if (!rock.bounced && away < 40) {
          hooks.shake(0.16 * rock.radius);
          hooks.thud(0.5);
        }
      }
      rock.bounced = true;
    }
    if (rock.y < ps.ledgeY - 45) rock.alive = false;

    if (
      !rock.hit &&
      !rider.isRespawning &&
      rider.branch === 'main' &&
      Math.abs(path.wrapDelta(rock.s, rider.s)) < rock.radius + 0.8 &&
      Math.abs(rock.d - rider.d) < rock.radius + 0.4 &&
      rock.y - rock.radius < rider.y + 1.6 &&
      rock.y + rock.radius > rider.y
    ) {
      rock.hit = true;
      this.hitPlayer = true;
      rider.knock(10, Math.sign(rock.vd) * 3.5, 0.66);
      hooks.hurt();
      rock.vy = 5;
    }
  }

  private chase(dt: number, rider: BikePhysics): void {
    const { hooks, path } = this.stage;
    const advanced = this.front + SLIDE_SPEED * dt;
    this.front = path.isCircuit ? path.wrapS(advanced) : advanced;
    const behind = path.wrapDelta(rider.s, this.front);
    if (behind > MAX_LAG) {
      this.front = path.advanceS(rider.s, -MAX_LAG);
    }
    if (rider.assist && path.wrapDelta(rider.s, this.front) < 8) {
      this.front = path.advanceS(rider.s, -8);
    }
    if (this.rng.chance(dt * 14)) {
      const s = path.advanceS(this.front, -this.rng.range(0, 8));
      const ps = path.samplePath(s, 'main');
      hooks.dust(path.toWorld(s, this.rng.range(-1, 1) * ps.halfWidth, ps.ledgeY), 1.6);
    }
    this.swallowCooldown -= dt;
    if (path.wrapDelta(this.front, rider.s) > -2 && path.wrapDelta(this.front, rider.s) < 16 && this.swallowCooldown <= 0) {
      this.swallowCooldown = 0.9;
      this.hitPlayer = true;
      this.front = path.advanceS(rider.s, -9);
      rider.knock(12, -this.wallAt(rider.s) * 2, 0.9);
      hooks.hurt();
    }
  }

  private setInstance(i: number, rock: Rock | null): void {
    if (!rock) {
      this.matrix.makeScale(0, 0, 0);
    } else {
      const ps = this.stage.path.samplePath(rock.s, 'main');
      this.pos.set(ps.trailPos.x + ps.right2D.x * rock.d, rock.y, ps.trailPos.z + ps.right2D.z * rock.d);
      this.quat.setFromAxisAngle(rock.axis, rock.spin);
      this.scale.set(rock.radius, rock.radius * 0.86, rock.radius * 0.94);
      this.matrix.compose(this.pos, this.quat, this.scale);
    }
    this.mesh.setMatrixAt(i, this.matrix);
  }

  /** The head of the slide: rocks tumbling down the trail itself. */
  private setChaser(i: number, time: number, riding: boolean): void {
    const s = this.front - (i % 3) * 2.6 - i * 0.7;
    if (!riding || s < 2) {
      this.matrix.makeScale(0, 0, 0);
    } else {
      const ps = this.stage.path.samplePath(s, 'main');
      const radius = 0.55 + 0.45 * Math.abs(Math.sin(i * 12.9));
      const lane = ((i * 0.618) % 1) * 2 - 1;
      const d = lane * (ps.halfWidth - 0.8) + Math.sin(time * 2 + i) * 0.5;
      const hop = Math.abs(Math.sin(time * (3.4 + i * 0.13) + i * 2)) * 1.5;
      this.pos.set(ps.trailPos.x + ps.right2D.x * d, ps.ledgeY + radius * 0.8 + hop, ps.trailPos.z + ps.right2D.z * d);
      this.quat.setFromAxisAngle(ps.right2D, -time * 9 - i);
      this.matrix.compose(this.pos, this.quat, this.scale.setScalar(radius));
      if (Math.abs(s - this.chaserColorS[i]) > 20) {
        this.chaserColorS[i] = s;
        this.colorInstance(
          FALLING + i,
          this.pos.x,
          ps.ledgeY + 10 + (i % 3) * 6,
          this.pos.z,
          (i * 0.6180339887) % 1
        );
      }
    }
    this.mesh.setMatrixAt(FALLING + i, this.matrix);
  }

  dispose(): void {
    this.geo.dispose();
    this.mesh.dispose();
  }
}

/**
 * Samples the linear-space stone color of a boulder broken off the cliff at `(wx, wy, wz)`,
 * matching `CanyonRockMaterial`'s strata & mountain geology across all 8 biomes.
 */
function sampleBiomeRockColor(
  path: CanyonPath,
  strata: StrataTexture,
  wx: number,
  wy: number,
  wz: number,
  variant: number,
  out: THREE.Color
): THREE.Color {
  const { theme } = path;
  const v2 = (variant * 7.131 + 0.27) % 1;

  if (theme.biomeId === 'himalaya') {
    // Stark charcoal-indigo metamorphic gneiss sheared by pale silver-blue leucogranite (matches CanyonRockMaterial)
    if (variant > 0.56) {
      const t = (variant - 0.56) / 0.44;
      out.setRGB(
        0.31 + t * 0.16,
        0.35 + t * 0.16,
        0.41 + t * 0.16
      );
    } else {
      const t = variant / 0.56;
      out.setRGB(
        0.075 + t * 0.09,
        0.088 + t * 0.095,
        0.118 + t * 0.105
      );
    }
    return out.multiplyScalar(0.92 + v2 * 0.18);
  }

  if (theme.biomeId === 'alpine_gorge') {
    // Clean cool alpine granite & pale silver-ivory Dolomite limestone (matches CanyonRockMaterial)
    const elevBias = THREE.MathUtils.smoothstep(wy, 250, 680) * 0.25;
    const t = THREE.MathUtils.clamp(variant * 0.78 + elevBias, 0, 1);
    out.setRGB(
      0.20 + t * 0.26,
      0.22 + t * 0.25,
      0.23 + t * 0.22
    );
    return out.multiplyScalar(0.92 + v2 * 0.16);
  }

  // Desert canyon biomes: sample directly from the local cliff's stratigraphic column with natural band scatter
  const strataT = THREE.MathUtils.clamp(
    computeStrataCoord(wx, wy, wz, path.strataMaxY) + (variant - 0.5) * 0.075,
    0,
    1
  );
  sampleFormationColor(strata, strataT, computeStrataFacies(wx, wz, strata.faciesOffset), out);
  // Subtle freshly-sheared rock brightness lift & per-rock value variation
  return out.multiplyScalar(0.92 + v2 * 0.22);
}

/**
 * One of the canyon's own sculpted boulders, centered and normalized to radius ~1.12.
 * Uses smooth welded vertex normals; object-space triplanar sampling in `createDynamicRockMaterial`
 * locks rock texture grain to the spinning boulder with zero UV seams.
 */
function createRockGeometry(boulder: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', boulder.attributes.position.clone());
  if (boulder.index) geo.setIndex(boulder.index.clone());
  geo.center();
  geo.computeBoundingSphere();
  const fit = 1.12 / geo.boundingSphere!.radius;
  geo.scale(fit, fit, fit);
  geo.computeVertexNormals();
  return geo;
}
