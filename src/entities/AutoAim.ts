import * as THREE from 'three';
import type { WorldObstacleIndex } from '../world/WorldObstacles';
import type { ShootableTarget } from './PistolCombat';

/**
 * Screen distances here are in half screen heights, so the sight moves the same on a phone, an iPad and an
 * ultrawide. 1 = from the middle of the screen to its top edge.
 */

/** Fastest the sight swings to a new target, and the slowest it creeps the last bit (per second). */
const MAX_SWING = 1.5;
const MIN_SWING = 0.22;
/** How eagerly it slows down as it closes in: higher brakes later. */
const SWING_EASE = 5.5;
/** Pause after losing a target before looking for the next (s). */
const REACTION = 0.16;
/** Close enough to call it locked on. */
const LOCKED_WITHIN = 0.045;
/** After this long on an outlaw's chest the sight rises to the head, over this long (s). */
const HEAD_AFTER = 0.55;
const AIR_HEAD_AFTER = 0.33;
const HEAD_RISE = 0.45;
/** How long the rider's own aiming is left alone after the last move (s). */
const HANDS_OFF = 0.55;
/** Targets are weighed up this often (s). Seeing whether rock is in the way is the costly part. */
const RETHINK_EVERY = 0.1;

const MIN_RANGE = 5;
const MAX_RANGE = 115;
/** Share of the screen, from the middle out, in which targets are picked up. */
const REACH_X = 0.9;
const REACH_Y = 0.86;
/** Where the sight rests with nothing to shoot at (NDC). */
const REST = new THREE.Vector2(0, 0.08);

interface AimOption {
  target: ShootableTarget;
  score: number;
}

function byScore(a: AimOption, b: AimOption): number {
  return a.score - b.score;
}
/** Head start the current target gets, so the sight doesn't dither between two. */
const LOYALTY = 0.4;

const PRIORITY: Record<ShootableTarget['kind'], number> = {
  // Keep rival players below PVE bandits & bullseyes so split-screen Auto-Aim doesn't steal PVE locks
  rival_rider: 0.15,
  bandit_body: 0.5,
  // Never picked directly: the sight goes for the chest and works its way up
  bandit_head: -Infinity,
  bullseye: 0.2,
  barrel: 0,
};

export interface AutoAimView {
  camera: THREE.PerspectiveCamera;
  targets: readonly ShootableTarget[];
  obstacles: WorldObstacleIndex | undefined;
  riderS: number;
  /** Where the sight is now, and since when the rider has left it alone (NDC, s). */
  aim: THREE.Vector2;
  sinceManualAim: number;
  /** Optional world muzzle origin so Auto-Aim checks both camera and gun LOS. */
  muzzlePos?: THREE.Vector3;
  /** Tightens chest-to-head rise while airborne ("Deadeye Air Window"). */
  airborne?: boolean;
}

/**
 * Picks a target and swings the sight onto it at a human pace. Firing is still up to the rider.
 *
 * While a target is held, only the gap between sight and target is stored, and that gap shrinks at a limited
 * speed. So a locked sight follows a target rushing past perfectly, but changing targets always takes a swing.
 */
export class AutoAim {
  enabled = false;
  /** The sight is on a target, and a shot now would hit. */
  locked = false;

  private target: ShootableTarget | null = null;
  private readonly gap = new THREE.Vector2();
  private heldFor = 0;
  private reaction = 0;
  private rethinkIn = 0;
  private readonly screen = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly goal = new THREE.Vector2();
  /** `choose` ranks reused option objects: `optionPool` keeps every one made so far. */
  private readonly options: AimOption[] = [];
  private readonly optionPool: AimOption[] = [];

  /** How long the sight has been settled on the current target (s); a steady sight shoots straighter. */
  get steadyFor(): number {
    return this.locked ? this.heldFor : 0;
  }

  reset(): void {
    this.target = null;
    this.locked = false;
    this.heldFor = 0;
    this.reaction = 0;
    this.rethinkIn = 0;
    this.gap.set(0, 0);
  }

  /** Moves the sight for this frame. Returns the new aim (NDC), or null to leave it alone. */
  update(dt: number, view: AutoAimView): THREE.Vector2 | null {
    const { camera, aim, sinceManualAim } = view;
    if (!this.enabled) {
      this.locked = false;
      return null;
    }
    if (sinceManualAim < HANDS_OFF) {
      // The rider is pointing at something: when they stop, whatever is nearest to it wins
      this.letGo(0);
      return null;
    }

    const aspect = camera.aspect;
    if (this.target && !this.canHold(this.target, camera)) this.letGo(REACTION);
    this.reaction -= dt;
    this.rethinkIn -= dt;
    if (this.reaction <= 0 && this.rethinkIn <= 0) {
      this.rethinkIn = RETHINK_EVERY;
      const next = this.choose(view);
      if (next !== this.target) {
        this.target = next;
        this.heldFor = 0;
        this.gap.copy(aim).sub(this.aimPoint(view.targets, camera, Boolean(view.airborne)));
      }
    }

    const goal = this.aimPoint(view.targets, camera, Boolean(view.airborne));
    if (!this.target) this.gap.copy(aim).sub(goal);
    const dx = this.gap.x * aspect;
    const distance = Math.hypot(dx, this.gap.y);
    const speed = THREE.MathUtils.clamp(distance * SWING_EASE, MIN_SWING, this.target ? MAX_SWING : MAX_SWING * 0.5);
    this.gap.multiplyScalar(distance > 1e-5 ? Math.max(0, 1 - (speed * dt) / distance) : 0);

    const left = Math.max(0, distance - speed * dt);
    this.locked = this.target !== null && left < LOCKED_WITHIN;
    if (this.locked) this.heldFor += dt;
    return this.goal.copy(goal).add(this.gap).clampScalar(-0.98, 0.98);
  }

  private letGo(pause: number): void {
    this.target = null;
    this.locked = false;
    this.heldFor = 0;
    this.reaction = pause;
    this.rethinkIn = 0;
  }

  /** NDC of a world point into `screen`; false when it's off screen or out of range. */
  private project(point: THREE.Vector3, camera: THREE.PerspectiveCamera, slack: number): boolean {
    const range = point.distanceTo(camera.position);
    this.screen.copy(point).project(camera);
    return (
      range > MIN_RANGE &&
      range < MAX_RANGE * slack &&
      this.screen.z > -1 &&
      this.screen.z < 1 &&
      Math.abs(this.screen.x) < REACH_X * slack &&
      Math.abs(this.screen.y) < REACH_Y * slack
    );
  }

  private canHold(target: ShootableTarget, camera: THREE.PerspectiveCamera): boolean {
    return target.active && this.project(target.worldPos, camera, 1.08);
  }

  /** Where the sight wants to be: the target, the head of an outlaw held long enough, or its resting place. */
  private aimPoint(
    targets: readonly ShootableTarget[],
    camera: THREE.PerspectiveCamera,
    airborne: boolean
  ): THREE.Vector2 {
    const { target } = this;
    if (!target) return this.goal.copy(REST);
    this.point.copy(target.worldPos);
    if (target.kind === 'bandit_body') {
      const headDelay = airborne ? AIR_HEAD_AFTER : HEAD_AFTER;
      const rise = THREE.MathUtils.smoothstep(this.heldFor, headDelay, headDelay + HEAD_RISE);
      if (rise > 0) {
        for (const t of targets) {
          if (t.id === target.id && t.kind === 'bandit_head' && t.active) {
            this.point.lerp(t.worldPos, rise);
            break;
          }
        }
      }
    }
    this.screen.copy(this.point).project(camera);
    return this.goal.set(this.screen.x, this.screen.y);
  }

  private choose({ camera, targets, obstacles, riderS, aim, muzzlePos }: AutoAimView): ShootableTarget | null {
    const options = this.options;
    options.length = 0;
    for (const target of targets) {
      const priority = target.priority ?? PRIORITY[target.kind];
      if (!target.active || priority === -Infinity) continue;
      if (!this.project(target.worldPos, camera, 1)) continue;
      const swing = Math.hypot((this.screen.x - aim.x) * camera.aspect, this.screen.y - aim.y);
      const range = target.worldPos.distanceTo(camera.position);
      const score =
        swing * 0.8 + (range / MAX_RANGE) * 0.9 - priority - (target === this.target ? LOYALTY : 0);
      let option = this.optionPool[options.length];
      if (!option) {
        option = { target, score };
        this.optionPool.push(option);
      } else {
        option.target = target;
        option.score = score;
      }
      options.push(option);
    }
    options.sort(byScore);
    // Best one that isn't behind rock (check camera AND gun muzzle LOS so low cover never causes false locks)
    for (let i = 0; i < Math.min(12, options.length); i++) {
      const { target } = options[i];
      const margin = Math.min(0.65, target.radius * 0.75);
      if (obstacles) {
        if (!obstacles.hasLineOfSight(camera.position, target.worldPos, riderS, 0.45, margin)) continue;
        if (muzzlePos && !obstacles.hasLineOfSight(muzzlePos, target.worldPos, riderS, 0.25, margin)) continue;
      }
      return target;
    }
    return null;
  }
}
