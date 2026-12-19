import * as THREE from 'three';
import type { CanyonPath, PathBranch } from '../world/CanyonPath';

export interface GhostPoseSource {
  readonly s: number;
  readonly d: number;
  readonly y: number;
  readonly branch: PathBranch;
  readonly worldQuat: THREE.Quaternion;
  readonly renderPos: THREE.Vector3;
}

/** Samples per second, and 16-bit values per sample: s, d, y, quaternion xyzw, branch. */
const RATE = 10;
const STRIDE = 8;
/** Version prefix so older v1 encodings (capped at 655.35 m elevation) are cleanly rejected. */
const GHOST_PREFIX = 'v2:';
/** Elevation encoding scale (5 cm/unit -> 0..3276.75 m range, covering 1080 m+ mountain & glider runs). */
const Y_SCALE = 20;
/** Recordings longer than this stop growing (s). */
const MAX_SECONDS = 420;

/** Writes down where the rider was, compactly enough for localStorage (~35 KB for two minutes). */
export class GhostRecorder {
  private samples: number[] = [];

  reset(): void {
    this.samples = [];
  }

  update(runTime: number, rider: GhostPoseSource): void {
    const due = Math.floor(runTime * RATE) + 1;
    while (this.samples.length / STRIDE < due && due <= MAX_SECONDS * RATE) {
      const q = rider.worldQuat;
      const enc = (val: number) => THREE.MathUtils.clamp(Math.round(val), -32768, 32767);
      this.samples.push(
        // Tenths of a metre (s), centimetres (d), 5 cm (y -> 0..3276.75 m), shifted to use the signed 16-bit range
        enc(rider.s * 10 - 32768),
        enc(rider.d * 100),
        enc(rider.y * Y_SCALE - 32768),
        ...[q.x, q.y, q.z, q.w].map((v) => enc(v * 32767)),
        rider.branch === 'alt' ? 1 : 0
      );
    }
  }

  /** Returns a copy of the recorded raw samples for live per-lap ghost playback without base64 overhead. */
  captureSamples(): Int16Array | null {
    return this.samples.length >= STRIDE * 2 ? Int16Array.from(this.samples) : null;
  }

  encode(): string {
    const bytes = new Uint8Array(Int16Array.from(this.samples).buffer);
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return GHOST_PREFIX + btoa(text);
  }
}

function decode(data: string): Int16Array | null {
  try {
    if (!data.startsWith(GHOST_PREFIX)) return null;
    const text = atob(data.slice(GHOST_PREFIX.length));
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
    const values = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    return values.length >= STRIDE * 2 ? values : null;
  } catch {
    return null;
  }
}

/** Your best run so far, riding alongside as a pale, see-through bike. */
export class GhostRider {
  readonly root: THREE.Object3D;
  readonly mapPos = new THREE.Vector3();
  mapVisible = false;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly path: CanyonPath;
  private samples: Int16Array | null = null;
  private readonly q0 = new THREE.Quaternion();
  private readonly q1 = new THREE.Quaternion();
  private readonly p1 = new THREE.Vector3();

  constructor(path: CanyonPath, vehicle: { root: THREE.Object3D }) {
    this.path = path;
    this.material = new THREE.MeshBasicMaterial({
      color: 0x9fd8ff,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.root = vehicle.root.clone(true);
    this.root.traverse((o) => {
      // Ensure GhostRider isn't cloned headless/torsoless if created while in Helmet Cam!
      o.visible = true;
      o.castShadow = false;
      if (o instanceof THREE.Mesh) o.material = this.material;
    });
    this.root.visible = false;
  }

  load(data: string | null): void {
    this.samples = data ? decode(data) : null;
    this.root.visible = false;
    this.mapVisible = false;
  }

  /** Directly loads an in-memory per-lap recording (used for live best-lap ghosts on circuits). */
  loadSamples(samples: Int16Array | null): void {
    this.samples = samples && samples.length >= STRIDE * 2 ? samples : null;
    this.root.visible = false;
    this.mapVisible = false;
  }

  get hasRecording(): boolean {
    return this.samples !== null;
  }

  private position(i: number, out: THREE.Vector3): THREE.Vector3 {
    const v = this.samples!;
    const o = i * STRIDE;
    const s = (v[o] + 32768) / 10;
    return out.copy(this.path.toWorld(s, v[o + 1] / 100, (v[o + 2] + 32768) / Y_SCALE, v[o + 7] ? 'alt' : 'main'));
  }

  update(runTime: number, rider: GhostPoseSource): void {
    const v = this.samples;
    if (!v) {
      this.mapVisible = false;
      return;
    }
    const last = v.length / STRIDE - 1;
    const at = runTime * RATE;
    if (at >= last) {
      this.root.visible = false;
      this.mapVisible = false;
      return;
    }
    const i = Math.floor(at);
    const t = at - i;
    const o = i * STRIDE;
    this.position(i, this.root.position).lerp(this.position(i + 1, this.p1), t);
    this.mapPos.copy(this.root.position);
    this.mapVisible = true;
    this.q0.set(v[o + 3], v[o + 4], v[o + 5], v[o + 6]).normalize();
    this.q1.set(v[o + 11], v[o + 12], v[o + 13], v[o + 14]).normalize();
    this.root.quaternion.slerpQuaternions(this.q0, this.q1, t);
    // Fade out when it's right on top of the rider, and don't draw it miles away
    const dist = this.root.position.distanceTo(rider.renderPos);
    this.material.opacity = 0.2 * THREE.MathUtils.smoothstep(dist, 1.2, 5);
    this.root.visible = dist > 1.2 && dist < 350;
  }

  /** Seconds the rider is ahead of (-) or behind (+) the ghost at this point on the trail, or null without one. */
  delta(runTime: number, s: number): number | null {
    const v = this.samples;
    if (!v) return null;
    if (this.path.isCircuit) {
      const L = this.path.totalLength;
      const toLapProgress = (rawS: number): number => {
        const p = (rawS - 24) % L;
        return p < 0 ? p + L : p;
      };
      const target = toLapProgress(s);
      let lo = 0;
      let hi = v.length / STRIDE - 1;
      const endProg = toLapProgress((v[hi * STRIDE] + 32768) / 10);
      if (target > endProg && endProg > L * 0.5) return null;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        const midProg = toLapProgress((v[mid * STRIDE] + 32768) / 10);
        if (midProg <= target) lo = mid;
        else hi = mid;
      }
      const loProg = toLapProgress((v[lo * STRIDE] + 32768) / 10);
      const hiProg = toLapProgress((v[hi * STRIDE] + 32768) / 10);
      const span = hiProg - loProg;
      const t = span > 0 ? THREE.MathUtils.clamp((target - loProg) / span, 0, 1) : 0;
      return runTime - (lo + t) / RATE;
    }
    const key = s * 10 - 32768;
    let lo = 0;
    let hi = v.length / STRIDE - 1;
    if (key > v[hi * STRIDE]) return null;
    // Crashes step the recording backwards a little; close enough for a split time
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (v[mid * STRIDE] <= key) lo = mid;
      else hi = mid;
    }
    const span = v[hi * STRIDE] - v[lo * STRIDE];
    const t = span > 0 ? (key - v[lo * STRIDE]) / span : 0;
    return runTime - (lo + t) / RATE;
  }

  dispose(): void {
    this.material.dispose();
  }
}
