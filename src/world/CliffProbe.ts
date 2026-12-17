import type { CanyonPath } from './CanyonPath';
import type { TerrainChunkColliderData } from './WorldObstacles';

/** Finds how far the cliff face is from the trail centre (m) at path position s and world height y. */
export type CliffProbe = (s: number, y: number) => number;

/** Reads cliff profiles straight out of the terrain grid, which is far cheaper than casting rays at it. */
export function createCliffProbe(path: CanyonPath, terrain: readonly TerrainChunkColliderData[]): CliffProbe {
  return (s, y) => {
    const ps = path.samplePath(s, 'main');
    const wall = ps.wallSide || -1;
    const fallback = ps.halfWidth + 1.5;
    const uRow = path.isCircuit ? (ps.canyonU ?? s) : s;
    const chunk = terrain.find((c) => uRow >= c.sStart && uRow <= c.sEnd);
    if (!chunk) return fallback;
    const { positions, totalCols, numRows } = chunk;
    const row = Math.max(
      0,
      Math.min(numRows - 1, Math.round(((uRow - chunk.sStart) / Math.max(1e-4, chunk.sEnd - chunk.sStart)) * (numRows - 1)))
    );
    let nearest = Infinity;
    let highestD = fallback;
    let highestY = -Infinity;
    let prevD = NaN;
    let prevY = NaN;
    for (let c = 0; c < totalCols; c++) {
      const i = (row * totalCols + c) * 3;
      const d =
        ((positions[i] - ps.trailPos.x) * ps.right2D.x + (positions[i + 2] - ps.trailPos.z) * ps.right2D.z) * wall;
      const h = positions[i + 1];
      if (d > ps.halfWidth - 0.5 && h > highestY) {
        highestY = h;
        highestD = d;
      }
      const crosses = (prevY - y) * (h - y) <= 0 && Math.abs(h - prevY) > 1e-3;
      if (crosses && d > ps.halfWidth - 0.5 && prevD > ps.halfWidth - 0.5) {
        nearest = Math.min(nearest, prevD + ((d - prevD) * (y - prevY)) / (h - prevY));
      }
      prevD = d;
      prevY = h;
    }
    // When y is above the local canyon rim (e.g. Bryce or high climbs), anchor to the highest cliff rim instead of falling back to halfWidth+1.5
    return nearest === Infinity ? (highestY > -Infinity ? highestD : fallback) : nearest;
  };
}
