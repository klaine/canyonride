import type * as THREE from 'three';
import type { CanyonPath } from '../../world/CanyonPath';
import type { BikePhysics } from '../BikePhysics';

/** A volume of blowing dust filling the canyon between two planes across the trail. */
export interface DustVolume {
  /** Along the trail, the way the rider is going. */
  axis: THREE.Vector3;
  /** Where the near face is, measured along the axis (world units), and how deep the cloud goes. */
  front: number;
  depth: number;
  /** 0..1 overall opacity, for fading the wall in as it gathers and out as it clears. */
  opacity: number;
}

/** What a big moment can do to the rest of the game. */
export interface MomentHooks {
  announce: (name: string, caption: string) => void;
  /** One-off camera kick. */
  shake: (amount: number) => void;
  /** Keeps the camera trembling at least this much for now. */
  tremor: (amount: number) => void;
  /** 0..1 deep rumble, held until changed. */
  rumble: (level: number) => void;
  hurt: () => void;
  thud: (strength: number) => void;
  dust: (position: THREE.Vector3, strength: number) => void;
  explode: (position: THREE.Vector3, groundY: number) => void;
  /** The dust cloud to draw, or null for clear air. */
  dustVolume: (volume: DustVolume | null) => void;
  bonus: (label: string, points: number) => void;
}

export interface MomentStage {
  path: CanyonPath;
  hooks: MomentHooks;
}

export interface Moment {
  readonly group: THREE.Object3D;
  update: (dt: number, time: number, rider: BikePhysics) => void;
  /** Back to how it was before the rider got here. */
  reset: () => void;
  dispose: () => void;
}
