import * as THREE from 'three';
import { createDynamicRockMaterial, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import type { BridgeDeck } from '../world/BridgeBuilder';
import type { CanyonPath } from '../world/CanyonPath';
import type { CliffProbe } from '../world/CliffProbe';
import type { StrataTexture } from '../world/StrataTexture';
import type { BikePhysics } from './BikePhysics';
import type { DirtBike } from './DirtBike';
import type { EncounterManager } from './EncounterManager';
import { BridgeCollapse } from './moments/BridgeCollapse';
import { DustWall } from './moments/DustWall';
import { FlashFlood } from './moments/FlashFlood';
import type { Moment, MomentHooks, MomentStage } from './moments/Moment';
import { OutlawRiders } from './moments/OutlawRiders';
import { Rockslide } from './moments/Rockslide';
import { tailWindowsFor } from './moments/TailTriggers';

/** Seconds a tail rider keeps at it before it drops back. */
const TAIL_GIVE_UP = 12;

export interface BigMomentsInput {
  path: CanyonPath;
  uniforms: CanyonShaderUniforms;
  hooks: MomentHooks;
  bike: DirtBike;
  decks: ReadonlyMap<number, BridgeDeck>;
  /** Shape for the rockslide's boulders. */
  boulder: THREE.BufferGeometry;
  cliffAt: CliffProbe;
  /** The seed's strata colours, so rockslide boulders match the wall they fall from. */
  strata: StrataTexture;
  encounters: () => EncounterManager;
  enemiesEnabled: () => boolean;
  /** Tail riders: enemies on, one bike rider (they would pick on whoever leads a split-screen race). */
  tailRidersEnabled: () => boolean;
}

/** The one or two things in each run you'll remember. Where they happen is planned in RunLayout.ts. */
export class BigMoments {
  readonly group = new THREE.Group();
  private readonly moments: Moment[] = [];
  private readonly tails: OutlawRiders[] = [];
  private readonly path: CanyonPath;
  private bridgeCollapse: BridgeCollapse | null = null;
  private readonly rockMat: THREE.MeshStandardMaterial;
  private readonly hooks: MomentHooks;
  /** Moments write shove/flooded only on the rider they are handed; split-screen hands over on a lead change. */
  private lastRider: BikePhysics | null = null;

  constructor({ path, uniforms, hooks, bike, decks, boulder, cliffAt, strata, encounters, enemiesEnabled, tailRidersEnabled }: BigMomentsInput) {
    this.path = path;
    this.hooks = hooks;
    const stage: MomentStage = { path, hooks };
    this.rockMat = createDynamicRockMaterial(uniforms);

    for (const section of path.layout.sections) {
      switch (section.type) {
        case 'rockslide':
          this.moments.push(new Rockslide(section, stage, boulder, this.rockMat, strata));
          break;
        case 'storm':
          this.moments.push(new DustWall(section, stage));
          break;
        case 'flood':
          this.moments.push(new FlashFlood(section, stage, uniforms, cliffAt));
          break;
        case 'chase': {
          const riders = new OutlawRiders(section, stage, [bike.createOutlaw(), bike.createOutlaw()], encounters);
          // With enemies switched off the stretch is simply open trail
          this.moments.push({
            group: riders.group,
            update: (dt, time, rider) => {
              if (enemiesEnabled()) riders.update(dt, time, rider);
            },
            reset: () => riders.reset(),
            dispose: () => riders.dispose(),
          });
          break;
        }
      }
    }
    // Seeded at runtime between the planned set pieces, so no layout (or LAYOUT_VERSION) depends on them
    for (const window of tailWindowsFor(path)) {
      const tail = new OutlawRiders(window, stage, [bike.createOutlaw()], encounters, { tail: { giveUpAfter: TAIL_GIVE_UP } });
      this.tails.push(tail);
      this.moments.push({
        group: tail.group,
        update: (dt, time, rider) => {
          if (tailRidersEnabled()) tail.update(dt, time, rider);
        },
        reset: () => tail.reset(),
        dispose: () => tail.dispose(),
      });
    }
    const bridge = path.layout.collapsingBridge;
    const deck = bridge && decks.get(bridge.id);
    if (bridge && deck) {
      this.bridgeCollapse = new BridgeCollapse(bridge, deck, stage);
      this.moments.push(this.bridgeCollapse);
    }
    for (const m of this.moments) this.group.add(m.group);
  }

  update(dt: number, time: number, rider: BikePhysics): void {
    if (this.lastRider !== rider) {
      this.releaseRider();
      this.lastRider = rider;
    }
    // On circuit runs, Lap 1 is a clean sighting lap; Big Moments & bridge collapse fire starting Lap 2!
    if (this.path.isCircuit && rider.lap < 2) return;
    for (const m of this.moments) m.update(dt, time, rider);
  }

  /** Telemetry only: where the tail riders work and what they are doing. */
  tailTelemetry(): ReturnType<OutlawRiders['telemetry']>[] {
    return this.tails.map((t) => t.telemetry());
  }

  /** Ensures the mutating circuit bridge is collapsed when entering Lap 3 (even if skipped via dev tools). */
  ensureBridgeCollapsedForFinalLap(): void {
    this.bridgeCollapse?.forceCollapsed();
  }

  /** Re-arms non-bridge moments (rockslide, flood, storm, outlaws) for periodic action in Infinite Hot Lap. */
  resetNonBridgeMoments(): void {
    for (const m of this.moments) {
      if (m !== this.bridgeCollapse) m.reset();
    }
    this.hooks.rumble(0);
    this.hooks.dustVolume(null);
  }

  private releaseRider(): void {
    if (!this.lastRider) return;
    this.lastRider.shove = 0;
    this.lastRider.flooded = false;
    this.lastRider = null;
  }

  reset(): void {
    for (const m of this.moments) m.reset();
    this.releaseRider();
    this.hooks.rumble(0);
    this.hooks.dustVolume(null);
  }

  dispose(): void {
    this.reset();
    for (const m of this.moments) m.dispose();
    this.rockMat.dispose();
  }
}
