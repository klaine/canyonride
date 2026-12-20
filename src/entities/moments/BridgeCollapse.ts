import * as THREE from 'three';
import { SeededRandom } from '../../core/SeededRandom';
import type { BridgeDeck } from '../../world/BridgeBuilder';
import type { BridgeDef } from '../../world/CanyonPath';
import type { BikePhysics } from '../BikePhysics';
import type { Moment, MomentStage } from './Moment';

const GRAVITY = 16;
/** The break runs along the deck this fast at first, then speeds up (m/s, m/s^2). */
const START_SPEED = 14;
const SPEED_UP = 3.2;
const TOP_SPEED = 24;
/** Planks shaken loose ahead of the rider before the break gets there. */
const LOOSE_SHARE = 0.13;
const FALL_TIME = 2.4;

interface Plank {
  start: number;
  count: number;
  s: number;
  loose: boolean;
  /** Seconds since it let go, or -1 while it still holds. */
  falling: number;
  spin: number;
  centre: THREE.Vector3;
  axis: THREE.Vector3;
}

/** A rope bridge lets go behind the rider, plank by plank. */
export class BridgeCollapse implements Moment {
  readonly group = new THREE.Group();
  private readonly bridge: BridgeDef;
  private readonly deck: BridgeDeck;
  private readonly stage: MomentStage;
  private readonly original: Float32Array;
  private readonly planks: Plank[];
  private readonly rel = new THREE.Vector3();
  private started = false;
  private done = false;
  /** The rider has made it across, or gone down with it. */
  private settled = false;
  private front = 0;
  private elapsed = 0;
  private creak = 0;

  constructor(bridge: BridgeDef, deck: BridgeDeck, stage: MomentStage) {
    this.bridge = bridge;
    this.deck = deck;
    this.stage = stage;
    const rng = new SeededRandom(`${stage.path.seed}-collapse`);
    this.original = (deck.mesh.geometry.attributes.position.array as Float32Array).slice();
    this.planks = deck.planks.map(({ start, count, s }) => {
      const centre = new THREE.Vector3();
      for (let v = start; v < start + count; v++) {
        centre.x += this.original[v * 3] / count;
        centre.y += this.original[v * 3 + 1] / count;
        centre.z += this.original[v * 3 + 2] / count;
      }
      return {
        start,
        count,
        s,
        centre,
        loose: rng.chance(LOOSE_SHARE),
        falling: -1,
        spin: rng.range(-4.5, 4.5),
        axis: new THREE.Vector3(rng.range(-1, 1), rng.range(-0.3, 0.3), rng.range(-1, 1)).normalize(),
      };
    });
  }

  reset(): void {
    if (this.started) {
      const attr = this.deck.mesh.geometry.attributes.position as THREE.BufferAttribute;
      (attr.array as Float32Array).set(this.original);
      attr.needsUpdate = true;
      for (const p of this.planks) p.falling = -1;
    }
    if (this.stage.path.isCircuit) {
      this.stage.path.collapsedBridgeIds.delete(this.bridge.id);
    }
    this.stage.path.brokenDeckIds.delete(this.bridge.id);
    this.started = false;
    this.done = false;
    this.settled = false;
    this.elapsed = 0;
  }

  /** Sets Lap 3 collapsed-bridge plank geometry: restores approach & exit ends while keeping the exact 20m middle gap blown out! */
  forceCollapsed(): void {
    const { path } = this.stage;
    if (path.isCircuit) {
      path.collapsedBridgeIds.add(this.bridge.id);
    }
    this.started = true;
    this.settled = true;
    this.done = true;
    this.front = this.bridge.sEnd + 10;
    const { sGapStart, sGapEnd } = path.getCollapsedBridgeGap(this.bridge);
    const attr = this.deck.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (const plank of this.planks) {
      if (plank.s >= sGapStart && plank.s <= sGapEnd) {
        plank.falling = FALL_TIME + 1;
        this.dropPlank(plank, attr);
      } else {
        plank.falling = -1;
        for (let v = plank.start; v < plank.start + plank.count; v++) {
          arr[v * 3] = this.original[v * 3];
          arr[v * 3 + 1] = this.original[v * 3 + 1];
          arr[v * 3 + 2] = this.original[v * 3 + 2];
        }
      }
    }
    attr.needsUpdate = true;
  }

  update(dt: number, _time: number, rider: BikePhysics): void {
    const { hooks, path } = this.stage;
    const { sStart, sEnd } = this.bridge;
    if (this.done) return;
    const on = rider.branch === 'main' && rider.s > sStart + 2 && rider.s < sEnd;
    if (!this.started) {
      if (!on) return;
      this.started = true;
      this.front = sStart - 8;
      hooks.announce('BRIDGE COLLAPSING!', "DON'T SLOW DOWN");
      hooks.shake(0.7);
      hooks.thud(1);
    }

    if (!rider.isRespawning) {
      this.elapsed += dt;
      this.front += (Math.min(TOP_SPEED, START_SPEED + SPEED_UP * this.elapsed) * dt) / path.arcScaleAt(this.front, 'main');
      if (rider.assist && on) this.front = Math.min(this.front, rider.s - 7);
      // On circuits the bridge stays broken for later laps and riders further back. Open that gap (and its launch
      // ramp) in physics only once the break has run past it: until then its planks still stand, and the rider who
      // set the collapse off is always ahead of the break, so opening it at the start put an unseen ramp and hole
      // under a deck that still looked whole.
      if (path.isCircuit && this.front >= path.getCollapsedBridgeGap(this.bridge).sGapEnd) {
        path.collapsedBridgeIds.add(this.bridge.id);
      }
    } else if (!this.settled && on) {
      // If the rider crashed mid-bridge during a collapse, place them safely past the bridge instead of onto vanished planks
      this.settled = true;
      hooks.rumble(0);
      rider.overrideRespawnAt(path.advanceS(sEnd, 10));
    }

    if (!this.settled && on && !rider.isRespawning) {
      hooks.tremor(0.34);
      hooks.rumble(0.8);
      this.creak -= dt;
      if (this.creak <= 0) {
        this.creak = 0.22;
        hooks.thud(0.35);
      }
      if (this.front > rider.s + 1) {
        this.settled = true;
        hooks.rumble(0);
        hooks.hurt();
        rider.wipeOut('WENT DOWN WITH THE BRIDGE', 22, path.advanceS(sEnd, 10));
      }
    } else if (!this.settled && path.wrapDelta(rider.s, sEnd) >= 0 && path.wrapDelta(rider.s, sEnd) < 120) {
      this.settled = true;
      hooks.rumble(0);
      hooks.bonus('BRIDGE OUT BEHIND YOU', 400);
    } else if (!on || rider.isRespawning) {
      hooks.rumble(0);
    }

    const attr = this.deck.mesh.geometry.attributes.position as THREE.BufferAttribute;
    let busy = this.front < sEnd + 2;
    let changed = false;
    for (const plank of this.planks) {
      if (plank.falling < 0) {
        const shaken = plank.loose && on && plank.s > rider.s + 5 && plank.s < rider.s + 24;
        if (plank.s >= this.front && !shaken) continue;
        plank.falling = 0;
      }
      if (plank.falling > FALL_TIME) continue;
      busy = true;
      changed = true;
      plank.falling += dt;
      this.dropPlank(plank, attr);
    }
    if (changed) attr.needsUpdate = true;
    // On linear runs the whole deck goes: once the break has passed its far end, riders further back fall too
    if (!path.isCircuit && this.front >= sEnd + 2) path.brokenDeckIds.add(this.bridge.id);
    if (!busy) this.done = true;
  }

  private dropPlank(plank: Plank, attr: THREE.BufferAttribute): void {
    const { centre, axis, falling } = plank;
    // Once it's deep in the gorge, put it out of sight for good
    const fall = falling > FALL_TIME ? 1000 : 0.5 * GRAVITY * falling * falling;
    for (let v = plank.start; v < plank.start + plank.count; v++) {
      this.rel
        .set(this.original[v * 3], this.original[v * 3 + 1], this.original[v * 3 + 2])
        .sub(centre)
        .applyAxisAngle(axis, plank.spin * falling);
      attr.setXYZ(v, centre.x + this.rel.x, centre.y + this.rel.y - fall, centre.z + this.rel.z);
    }
  }

  dispose(): void {
    // The deck belongs to the bridge
  }
}
