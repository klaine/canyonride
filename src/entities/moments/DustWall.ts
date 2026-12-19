import * as THREE from 'three';
import type { Stretch } from '../../world/RunLayout';
import type { BikePhysics } from '../BikePhysics';
import type { DustVolume, Moment, MomentStage } from './Moment';

/** How far off the wall is when it shows up, how fast it comes, and how deep it goes (m, m/s). */
const FIRST_SEEN = 265;
const APPROACH_SPEED = 21;
const DEPTH = 235;
/** How long the wall takes to fade in as it rolls up the canyon (s). */
const FADE_IN_TIME = 2.6;
/** Strongest sideways gust (m/s^2). */
const GUST = 7;

/** A wall of dust rolls up the canyon and over the rider: next to no visibility, and gusts that shove. */
export class DustWall implements Moment {
  readonly group = new THREE.Group();
  private readonly stretch: Stretch;
  private readonly stage: MomentStage;
  private readonly volume: DustVolume = { axis: new THREE.Vector3(0, 0, -1), front: 0, depth: DEPTH, opacity: 0 };
  private active = false;
  private done = false;
  private age = 0;

  constructor(stretch: Stretch, stage: MomentStage) {
    this.stretch = stretch;
    this.stage = stage;
  }

  private lastRider: BikePhysics | null = null;

  reset(): void {
    if (this.lastRider) this.lastRider.shove = 0;
    if (this.active) this.stage.hooks.dustVolume(null);
    this.active = false;
    this.done = false;
    this.age = 0;
    this.volume.opacity = 0;
  }

  update(dt: number, time: number, rider: BikePhysics): void {
    this.lastRider = rider;
    const { hooks, path } = this.stage;
    const { axis } = this.volume;
    if (!this.active) {
      if (this.done || rider.branch !== 'main' || rider.s < this.stretch.sStart || rider.s > this.stretch.sEnd) return;
      this.active = true;
      this.age = 0;
      const ahead = path.samplePath(path.advanceS(rider.s, 120), 'main').trailPos;
      axis.copy(ahead).sub(path.samplePath(rider.s, 'main').trailPos).setY(0).normalize();
      this.volume.front = rider.worldPos.dot(axis) + FIRST_SEEN;
    }

    if (rider.isRespawning) {
      rider.shove = 0;
      hooks.rumble(0);
      return;
    }

    this.age += dt;
    this.volume.front -= APPROACH_SPEED * dt;
    const into = rider.worldPos.dot(axis) - this.volume.front;
    const fadeIn = THREE.MathUtils.smoothstep(this.age, 0, FADE_IN_TIME);
    const fadeOut = 1 - THREE.MathUtils.smoothstep(into, DEPTH, DEPTH + 25);
    const opacity = fadeIn * fadeOut;
    this.volume.opacity = opacity;
    const inside = THREE.MathUtils.smoothstep(into, -15, 25) * (1 - THREE.MathUtils.smoothstep(into, DEPTH - 30, DEPTH + 10));
    hooks.dustVolume(this.volume);
    hooks.rumble((0.25 + 0.55 * inside) * opacity);
    hooks.tremor(0.16 * inside * opacity);
    // Gusts build and drop away on two uneven rhythms, so they can be felt coming but not counted
    const gust = Math.sin(time * 1.9) * 0.65 + Math.sin(time * 0.83 + 1.7) * 0.6;
    rider.shove = rider.assist ? 0 : gust * GUST * inside * opacity;

    if (into > DEPTH + 25) {
      this.active = false;
      this.done = true;
      rider.shove = 0;
      hooks.dustVolume(null);
      hooks.rumble(0);
      hooks.bonus('RODE OUT THE STORM', 500);
    }
  }

  dispose(): void {
    this.reset();
  }
}
