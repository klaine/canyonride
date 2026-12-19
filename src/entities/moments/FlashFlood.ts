import * as THREE from 'three';
import type { Stretch } from '../../world/RunLayout';
import { buildWaterfall, createWaterMaterials, FALL_HEIGHT, WaterMaterials } from '../../world/Waterfall';
import type { CanyonShaderUniforms } from '../../shaders/CanyonRockMaterial';
import type { BikePhysics } from '../BikePhysics';
import type { Moment, MomentStage } from './Moment';

const TORRENTS = 5;
/** Half the width of each torrent where it crosses the trail (m). */
const HALF_WIDTH = 6.5;
/** A torrent breaks over the rim when the rider is this far away (m); the water then runs this fast (m/s). */
const TRIGGER_AHEAD = 92;
const WATER_SPEED = 27;
/** How hard the current shoves toward the gorge (m/s^2). */
const CURRENT = 12;

interface Torrent {
  s: number;
  group: THREE.Group;
  materials: WaterMaterials;
  /** Metres the water has run since it broke over the rim. */
  front: number;
  running: boolean;
}

/** Cloudburst: muddy torrents break over the cliff one after another and sweep across the trail. */
export class FlashFlood implements Moment {
  readonly group = new THREE.Group();
  private readonly torrents: Torrent[] = [];
  private readonly stretch: Stretch;
  private readonly stage: MomentStage;
  private done = false;
  private enteredStretch = false;
  private rumbleActive = false;

  constructor(
    stretch: Stretch,
    stage: MomentStage,
    uniforms: CanyonShaderUniforms,
    cliffAt: (s: number, y: number) => number
  ) {
    this.stretch = stretch;
    this.stage = stage;
    const spacing = (stretch.sEnd - stretch.sStart - 60) / (TORRENTS - 1);
    for (let i = 0; i < TORRENTS; i++) {
      const s = stretch.sStart + 38 + i * spacing;
      const materials = createWaterMaterials(uniforms, true);
      const group = buildWaterfall(stage.path, { s, halfLength: HALF_WIDTH }, materials, cliffAt, true);
      this.group.add(group);
      this.torrents.push({ s, group, materials, front: 0, running: false });
    }
    this.reset();
  }

  reset(): void {
    if (this.rumbleActive) this.stage.hooks.rumble(0);
    this.done = false;
    this.enteredStretch = false;
    this.rumbleActive = false;
    for (const t of this.torrents) {
      t.front = 0;
      t.running = false;
      t.group.visible = false;
    }
  }

  update(dt: number, _time: number, rider: BikePhysics): void {
    const { hooks, path } = this.stage;
    const onTrail = rider.branch === 'main' && rider.s > this.stretch.sStart - 60 && rider.s < this.stretch.sEnd + 30;
    if (rider.branch === 'main' && rider.s >= this.stretch.sStart && rider.s <= this.stretch.sEnd) {
      this.enteredStretch = true;
    }
    let shove = 0;
    let wet = false;
    let nearest = Infinity;
    for (const t of this.torrents) {
      const ahead = path.wrapDelta(t.s, rider.s);
      if (!t.running && onTrail && ahead < TRIGGER_AHEAD && ahead > -20) {
        t.running = true;
        t.group.visible = true;
        if (ahead > 0) hooks.shake(0.3);
      }
      if (!t.running) continue;
      const before = t.front;
      t.front += WATER_SPEED * dt;
      t.materials.water.uniforms.uFront.value = t.front;
      const ps = path.samplePath(t.s, 'main');
      if (before < FALL_HEIGHT && t.front >= FALL_HEIGHT && Math.abs(ahead) < 80) {
        hooks.thud(0.9);
        hooks.shake(0.25);
        hooks.dust(path.toWorld(t.s, (ps.wallSide || -1) * ps.halfWidth * 0.7, ps.ledgeY), 2);
      }
      t.materials.mist.visible = t.front > FALL_HEIGHT;
      nearest = Math.min(nearest, Math.abs(ahead));
      if (ahead < -230) t.group.visible = false;
      // Only where the water has got to: it spreads from the cliff toward the gorge (riders can jump clear above the sheet)
      const reached = t.front - FALL_HEIGHT;
      const fromCliff = ps.halfWidth - rider.d * (ps.wallSide || -1);
      if (
        onTrail &&
        !rider.isRespawning &&
        rider.y <= ps.ledgeY + 1.65 &&
        Math.abs(ahead) < HALF_WIDTH &&
        reached > fromCliff
      ) {
        wet = true;
        if (!rider.assist) {
          shove = -(ps.wallSide || -1) * CURRENT * (1 - Math.abs(ahead / HALF_WIDTH) ** 3);
        }
      }
    }
    if (!onTrail && !wet) {
      if (this.rumbleActive) {
        this.rumbleActive = false;
        rider.shove = 0;
        rider.flooded = false;
        hooks.rumble(0);
      }
      if (!this.done && this.enteredStretch && rider.s >= this.stretch.sEnd && rider.branch === 'main' && this.torrents[0].running) {
        this.done = true;
        hooks.bonus('BEAT THE FLOOD', 500);
      }
      return;
    }
    rider.shove = rider.assist || rider.isRespawning ? 0 : shove;
    rider.flooded = !rider.assist && !rider.isRespawning && wet;
    if (nearest < Infinity) {
      this.rumbleActive = true;
      hooks.rumble(0.35 + 0.5 * Math.max(0, 1 - nearest / 60));
    }
  }

  dispose(): void {
    for (const t of this.torrents) {
      t.group.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Points) o.geometry.dispose();
      });
      t.materials.water.dispose();
      t.materials.mist.dispose();
    }
  }
}
