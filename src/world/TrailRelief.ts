import type { PathBranch } from './CanyonPath';

/** Lateral offsets (m, around the rut centre) of the extra trail columns that resolve the rut & its lips. */
export const RUT_COLUMN_OFFSETS = [-1.3, -0.85, -0.55, -0.27, 0, 0.27, 0.55, 0.85, 1.3] as const;

/**
 * Rut groove half-width and depth, and the dirt pushed up along each side of it (m).
 * Kept gentler than the ~14 deg sunset sun, so the rut shades softly instead of casting one hard shadow line.
 */
const RUT_HALF_WIDTH = 0.56;
const RUT_DEPTH = 0.1;
const LIP_OFFSET = 1.0;
const LIP_WIDTH = 0.4;
const LIP_HEIGHT = 0.04;
/** Gentle throttle-chop rollers in patches along the trail. */
const ROLLER_HEIGHT = 0.06;
const ROLLER_FREQ = 0.62;

/** Distance over which the relief eases in & out around anything that must sit on the bare ledge (m). */
const FADE_LENGTH = 7;

interface Noise2D {
  noise2D(x: number, y: number): number;
}

function smooth01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/**
 * The worn shape of the trail: one wandering wheel rut with pushed-up lips, plus patches of rollers.
 *
 * Terrain mesh, bike physics and suspension all read this same profile, so what the wheels feel is what
 * you see. It fades to nothing around kickers, drop lips, bridges, the fork and the finish, whose own
 * geometry is built exactly on the bare ledge.
 */
export class TrailRelief {
  private readonly noise: Noise2D;
  private readonly fade: Record<PathBranch, Float32Array>;

  constructor(noise: Noise2D, lengthM: number, blocked: Record<PathBranch, readonly [number, number][]>) {
    this.noise = noise;
    const bake = (intervals: readonly [number, number][]): Float32Array => {
      const out = new Float32Array(Math.ceil(lengthM) + 2).fill(1);
      for (let s = 0; s < out.length; s++) {
        for (const [a, b] of intervals) {
          const dist = s < a ? a - s : s > b ? s - b : 0;
          out[s] = Math.min(out[s], smooth01(dist / FADE_LENGTH));
        }
      }
      return out;
    };
    this.fade = { main: bake(blocked.main), alt: bake(blocked.alt) };
  }

  private fadeAt(s: number, branch: PathBranch): number {
    const table = this.fade[branch];
    if (s <= 0 || s >= table.length - 1) return 0;
    const i = Math.floor(s);
    return table[i] + (table[i + 1] - table[i]) * (s - i);
  }

  /** Lateral position of the rut centre (m from the trail centreline). */
  rutCenter(s: number, halfWidth: number, branch: PathBranch): number {
    return halfWidth * 0.3 * this.noise.noise2D(s * 0.011, branch === 'alt' ? 98.3 : 91.3);
  }

  /** How worn-in the rut is at (s, d): 0 = untouched trail, 1 = bottom of a deep rut. */
  rutAmount(s: number, d: number, halfWidth: number, branch: PathBranch): number {
    const fade = this.fadeAt(s, branch);
    if (fade <= 0) return 0;
    const u = (d - this.rutCenter(s, halfWidth, branch)) / RUT_HALF_WIDTH;
    return fade * (0.72 + 0.28 * this.noise.noise2D(s * 0.021, 33.1)) * Math.exp(-u * u);
  }

  /** Height offset (m) to add to the bare ledge. */
  height(s: number, d: number, halfWidth: number, branch: PathBranch): number {
    const fade = this.fadeAt(s, branch);
    if (fade <= 0) return 0;
    const off = d - this.rutCenter(s, halfWidth, branch);
    const wear = 0.72 + 0.28 * this.noise.noise2D(s * 0.021, 33.1);
    const u = off / RUT_HALF_WIDTH;
    const lip = (Math.abs(off) - LIP_OFFSET) / LIP_WIDTH;
    // Each lip is shoved up unevenly along its length
    const shove = 0.55 + 0.75 * this.noise.noise2D(s * 0.31, off > 0 ? 17.9 : 47.2);
    const rut = (LIP_HEIGHT * shove * Math.exp(-lip * lip) - RUT_DEPTH * Math.exp(-u * u)) * wear;

    const patch = Math.max(0, this.noise.noise2D(s * 0.013, 61.2));
    const toEdge = 1 - smooth01((Math.abs(d) / Math.max(1, halfWidth) - 0.62) / 0.3);
    const rollers =
      ROLLER_HEIGHT * Math.sin(s * ROLLER_FREQ + 3 * this.noise.noise2D(s * 0.01, 5.5)) * patch * toEdge;

    return (rut + rollers) * fade;
  }

  /**
   * Stones & chatter too small for the mesh, felt through the suspension only (m).
   * Rougher outside the packed rut.
   */
  chatter(s: number, d: number, halfWidth: number, branch: PathBranch): number {
    const loose = 1 - 0.65 * this.rutAmount(s, d, halfWidth, branch);
    return (0.026 * this.noise.noise2D(s * 1.7, d * 1.1 + 12.4) + 0.012 * this.noise.noise2D(s * 4.6, d * 2.3)) * loose;
  }
}
