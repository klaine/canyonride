import * as THREE from 'three';
import type { CanyonPath, PathBranch } from './CanyonPath';
import { createStuntFrame, evalStuntFrame } from './StuntTrack';

interface TrackCorridorNode {
  branch: PathBranch;
  x: number;
  y: number;
  z: number;
  rx: number;
  rz: number;
  minD: number;
  maxD: number;
  maxAbsD: number;
  headroom: number;
}

const CELL_SIZE = 32;
const SAMPLE_STEP = 2;

function cellKey(cx: number, cz: number): number {
  return (cx + 16384) * 32768 + (cz + 16384);
}

/**
 * Exact horizontal radius (XZ) and vertical extent (Y) of a BufferGeometry in local space.
 */
export interface GeoLocalBounds {
  radiusXZ: number;
  minY: number;
  maxY: number;
}

export function computeGeoLocalBounds(geo: THREE.BufferGeometry): GeoLocalBounds {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  let maxR2 = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r2 = x * x + z * z;
    if (r2 > maxR2) maxR2 = r2;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    radiusXZ: Math.sqrt(maxR2),
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 1,
  };
}

/**
 * Fast 2D-grid spatial index over EVERY playable corridor segment of a CanyonPath
 * (both 'main' and diverging 'alt' branches, including fork flares, bridges, jump arcs,
 * and multi-tier circuit loops). Used by decorative formations and trees so nothing
 * without physics collision ever intrudes into any rideable lane.
 */
export class TrackClearanceIndex {
  private readonly cells = new Map<number, TrackCorridorNode[]>();
  private maxCorridorHalfSpan = 8;

  constructor(path: CanyonPath) {
    this.indexBranch(path, 'main', 0, path.totalLength);
    this.indexStunts(path);

    if (path.forkZones.length > 0 && path.altSamples.length > 0) {
      const indexedSpans: Array<[number, number]> = [];
      for (const fz of path.forkZones) {
        const fStart = Math.max(0, Math.floor((fz.sWidenStart - 16) / SAMPLE_STEP) * SAMPLE_STEP);
        const fEnd = Math.min(path.totalLength, Math.ceil((fz.sMergeEnd + 16) / SAMPLE_STEP) * SAMPLE_STEP);
        this.indexBranch(path, 'alt', fStart, fEnd);
        indexedSpans.push([fStart, fEnd]);
      }

      // Safety pass: catch any circuit alt samples outside forkZone bounds if they diverge from main
      for (let s = 0; s <= path.totalLength; s += SAMPLE_STEP) {
        if (indexedSpans.some(([a, b]) => s >= a && s <= b)) continue;
        const pm = path.samplePath(s, 'main');
        const pa = path.samplePath(s, 'alt');
        const dx = pa.trailPos.x - pm.trailPos.x;
        const dy = pa.ledgeY - pm.ledgeY;
        const dz = pa.trailPos.z - pm.trailPos.z;
        if (dx * dx + dy * dy + dz * dz > 0.25) {
          this.addSample(path, 'alt', s);
        }
      }
    }
  }

  /** Loops and corkscrews leave the trail's corridor, so their decks (and the rider above or below them) go in too. */
  private indexStunts(path: CanyonPath): void {
    const fr = createStuntFrame();
    for (const st of path.stunts) {
      const steps = Math.ceil(st.arcLength / 1.5);
      const reach = st.halfWidth + 1.5;
      for (let i = 0; i <= steps; i++) {
        evalStuntFrame(st, i / steps, 0, fr);
        this.addNode({
          branch: st.branch,
          x: fr.pos.x,
          y: fr.pos.y - 3,
          z: fr.pos.z,
          rx: st.right.x,
          rz: st.right.z,
          minD: -reach,
          maxD: reach,
          maxAbsD: reach,
          headroom: 6.5,
        });
      }
    }
  }

  private indexBranch(path: CanyonPath, branch: PathBranch, sFrom: number, sTo: number): void {
    for (let s = sFrom; s <= sTo; s += SAMPLE_STEP) {
      this.addSample(path, branch, s);
    }
    if (sTo % SAMPLE_STEP !== 0) {
      this.addSample(path, branch, sTo);
    }
  }

  private addSample(path: CanyonPath, branch: PathBranch, s: number): void {
    const ps = path.samplePath(s, branch);
    const surf = path.getSurfaceInfo(s, 0, undefined, branch);
    const minD = Math.min(surf.minLedgeD, -ps.halfWidth);
    const maxD = Math.max(surf.maxLedgeD, ps.halfWidth);
    const maxAbsD = Math.max(Math.abs(minD), Math.abs(maxD));
    if (maxAbsD > this.maxCorridorHalfSpan) this.maxCorridorHalfSpan = maxAbsD;

    const node: TrackCorridorNode = {
      branch,
      x: ps.trailPos.x,
      y: ps.ledgeY,
      z: ps.trailPos.z,
      rx: ps.right2D.x,
      rz: ps.right2D.z,
      minD,
      maxD,
      maxAbsD,
      // Give generous vertical clearance over gap jumps and bridge spans
      headroom: surf.isGapAir ? 18.0 : ps.onBridge ? 10.0 : 6.5,
    };
    this.addNode(node);
  }

  private addNode(node: TrackCorridorNode): void {

    const cx = Math.floor(node.x / CELL_SIZE);
    const cz = Math.floor(node.z / CELL_SIZE);
    const key = cellKey(cx, cz);
    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
    }
    bucket.push(node);
  }

  /**
   * Returns true if a vertical cylinder centered at `(wx, wz)` with horizontal radius `radiusXZ`
   * and vertical span `[minY, maxY]` intrudes within `marginXZ` of any playable track corridor
   * (`main` or `alt`).
   */
  overlapsTrack(
    wx: number,
    wz: number,
    radiusXZ: number,
    minY: number,
    maxY: number,
    marginXZ = 1.0,
    excludeBranch?: PathBranch
  ): boolean {
    const reach = radiusXZ + marginXZ;
    const searchSpan = reach + this.maxCorridorHalfSpan + SAMPLE_STEP;
    const minCx = Math.floor((wx - searchSpan) / CELL_SIZE);
    const maxCx = Math.floor((wx + searchSpan) / CELL_SIZE);
    const minCz = Math.floor((wz - searchSpan) / CELL_SIZE);
    const maxCz = Math.floor((wz + searchSpan) / CELL_SIZE);
    const lonLimit = reach + SAMPLE_STEP * 0.65;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.cells.get(cellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const n = bucket[i];
          if (excludeBranch && n.branch === excludeBranch) continue;
          if (maxY < n.y - 1.5 || minY > n.y + n.headroom) continue;

          const dx = wx - n.x;
          const dz = wz - n.z;
          // Quick bounding-circle reject before projecting onto track basis
          const maxR = reach + n.maxAbsD + SAMPLE_STEP * 0.65;
          if (dx * dx + dz * dz > maxR * maxR) continue;

          // Project onto track tangent (-rz, rx) and right (rx, rz)
          const lon = Math.abs(-dx * n.rz + dz * n.rx);
          if (lon > lonLimit) continue;

          const lat = dx * n.rx + dz * n.rz;
          if (lat >= n.minD - reach && lat <= n.maxD + reach) {
            return true;
          }
        }
      }
    }
    return false;
  }
}
