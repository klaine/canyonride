// Per-vertex offset of the terrain from its own surface smoothed along the canyon (`aWallFlat`).
//
// The kernel's walls jog in and out by up to ~10 m from one row to the next (blocks ~5-20 m long down the
// canyon). Vertex normals are smooth across those jogs, so from a distance the blocks barely shade, but a level
// bed contact drawn on them steps up and down in perspective: with crisp strata beds that read as rectangular
// stair-steps on far walls. The rock shader uses this offset past ~150 m to read the strata height where the
// view ray meets the smoothed wall instead (`canyonStrataFlatY`), so contacts run on as continuous lines.
//
// Main thread only, three.js-free, derived from the worker's payload (no change to positions, the worker or the
// world key). Offsets are measured along the smoothed normal; rows are smoothed with a tent ~WALL_FLAT_HALF_M
// either side, across chunk seams where the neighbouring chunk shares the seam row, and taper to 0 at a seam
// with no such neighbour so both sides agree there.

/** Half-width (world metres along the rows) of the tent filter that defines the smoothed wall. */
export const WALL_FLAT_HALF_M = 14;
/** Most rows either side the filter takes (vista chunks have ~6 m rows, playable ~2 m). */
const WALL_FLAT_MAX_ROWS = 12;
/** Offsets are clamped to this many metres either way. */
export const WALL_FLAT_MAX_M = 24;

export interface WallFlatChunk {
  readonly sStart: number;
  readonly sEnd: number;
  readonly numRows: number;
  readonly totalCols: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
}

function isGrid(ch: WallFlatChunk): boolean {
  return ch.numRows >= 2 && ch.totalCols >= 1 && ch.positions.length === ch.numRows * ch.totalCols * 3 && ch.normals.length === ch.positions.length;
}

/** Chunks with the same columns and row step share one filter width per column (so seams agree). */
function groupKey(ch: WallFlatChunk): string {
  return `${ch.totalCols}:${((ch.sEnd - ch.sStart) / Math.max(1, ch.numRows - 1)).toFixed(0)}`;
}

const rowRadiusCache = new WeakMap<readonly WallFlatChunk[], Map<string, Int32Array>>();

/** Filter half-width in rows per column for chunks of `key`: from the median row spacing over all of them. */
function rowRadii(chunks: readonly WallFlatChunk[], key: string): Int32Array {
  let byKey = rowRadiusCache.get(chunks);
  if (!byKey) {
    byKey = new Map();
    rowRadiusCache.set(chunks, byKey);
  }
  const cached = byKey.get(key);
  if (cached) return cached;
  const group = chunks.filter((c) => isGrid(c) && groupKey(c) === key);
  const C = group[0].totalCols;
  const radii = new Int32Array(C);
  const chords: number[] = [];
  for (let k = 0; k < C; k++) {
    chords.length = 0;
    for (const c of group) {
      // Row spacing of this column: chord over the chunk (jogs would inflate a sum of steps)
      const P = c.positions;
      const a = k * 3;
      const b = ((c.numRows - 1) * C + k) * 3;
      chords.push(Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]) / (c.numRows - 1));
    }
    chords.sort((x, y) => x - y);
    const chord = chords[chords.length >> 1];
    radii[k] = Math.max(1, Math.min(WALL_FLAT_MAX_ROWS, Math.round(WALL_FLAT_HALF_M / Math.max(chord, 0.25))));
  }
  byKey.set(key, radii);
  return radii;
}

/** True when `b`'s first row is `a`'s last row (same columns and row step, same positions). */
function sharesSeam(a: WallFlatChunk, b: WallFlatChunk): boolean {
  if (!isGrid(a) || !isGrid(b) || groupKey(a) !== groupKey(b)) return false;
  const C = a.totalCols;
  const offA = (a.numRows - 1) * C * 3;
  for (let i = 0; i < C * 3; i++) {
    if (Math.abs(a.positions[offA + i] - b.positions[i]) > 1e-3) return false;
  }
  return true;
}

/**
 * `aWallFlat` for `chunks[index]`: signed metres of each vertex in front of (+, along the smoothed normal) or
 * behind (-) the surface smoothed along the rows. All zeros when the chunk is not a plain row x column grid.
 */
export function computeWallFlatOffsets(chunks: readonly WallFlatChunk[], index: number): Float32Array {
  const ch = chunks[index];
  const out = new Float32Array(ch.positions.length / 3);
  if (!isGrid(ch)) return out;
  const n = ch.numRows;
  const C = ch.totalCols;
  const count = chunks.length;
  // Neighbours along the canyon (ring canyons wrap), only when they share the seam row
  const prevCand = chunks[(index - 1 + count) % count];
  const nextCand = chunks[(index + 1) % count];
  const prev = count > 1 && sharesSeam(prevCand, ch) ? prevCand : null;
  const next = count > 1 && sharesSeam(ch, nextCand) ? nextCand : null;

  const P = ch.positions;
  const N = ch.normals;
  const radii = rowRadii(chunks, groupKey(ch));
  for (let k = 0; k < C; k++) {
    const R = radii[k];
    for (let r = 0; r < n; r++) {
      let sw = 0;
      let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
      for (let j = -R; j <= R; j++) {
        const rr = r + j;
        let src: Float32Array;
        let srcN: Float32Array;
        let row: number;
        if (rr < 0) {
          if (!prev || prev.numRows - 1 + rr < 0) continue;
          src = prev.positions;
          srcN = prev.normals;
          row = prev.numRows - 1 + rr;
        } else if (rr >= n) {
          if (!next || rr - (n - 1) >= next.numRows) continue;
          src = next.positions;
          srcN = next.normals;
          row = rr - (n - 1);
        } else {
          src = P;
          srcN = N;
          row = rr;
        }
        const w = 1 - Math.abs(j) / (R + 1);
        const o = (row * C + k) * 3;
        px += src[o] * w;
        py += src[o + 1] * w;
        pz += src[o + 2] * w;
        nx += srcN[o] * w;
        ny += srcN[o + 1] * w;
        nz += srcN[o + 2] * w;
        sw += w;
      }
      const nl = Math.hypot(nx, ny, nz);
      if (sw <= 0 || nl < 1e-6) continue;
      const o = (r * C + k) * 3;
      let d = ((P[o] - px / sw) * nx + (P[o + 1] - py / sw) * ny + (P[o + 2] - pz / sw) * nz) / nl;
      // Taper to 0 at a seam with no matching neighbour, so the two chunks agree on the seam row
      if (!prev && r < R) d *= r / R;
      if (!next && n - 1 - r < R) d *= (n - 1 - r) / R;
      out[r * C + k] = Math.max(-WALL_FLAT_MAX_M, Math.min(WALL_FLAT_MAX_M, d));
    }
  }
  return out;
}

/** A terrain chunk with its baked wall data (`aWallMeta`, 4 bytes per vertex, R = pour-off strength). */
export interface WallMetaChunk extends WallFlatChunk {
  readonly wallMetas: Uint8Array;
}

/**
 * `aWallMeta` for `chunks[index]` with the pour-off strength (R) smoothed along the rows by the same tent
 * (~WALL_FLAT_HALF_M either side, across shared seams) as the smoothed wall. The worker bakes R per row, so where a
 * pour-off starts it rises within a row or two; the rock shader's varnish streaks would end on that plumb line,
 * drawing curtains with ruled sides. Spread over ~28 m, the streaks thin and shorten across it instead. At a seam
 * with no matching neighbour the result tapers back to the raw value so both chunks agree on the seam row.
 * G, B and A are copied unchanged; returns the chunk's own array when it is not a plain grid.
 */
export function smoothWallPourOffs(chunks: readonly WallMetaChunk[], index: number): Uint8Array {
  const ch = chunks[index];
  const src = ch.wallMetas;
  if (!isGrid(ch) || src.length !== ch.numRows * ch.totalCols * 4) return src;
  const out = new Uint8Array(src);
  const n = ch.numRows;
  const C = ch.totalCols;
  const count = chunks.length;
  const prevCand = chunks[(index - 1 + count) % count];
  const nextCand = chunks[(index + 1) % count];
  const prev = count > 1 && sharesSeam(prevCand, ch) && prevCand.wallMetas.length === prevCand.numRows * C * 4 ? prevCand : null;
  const next = count > 1 && sharesSeam(ch, nextCand) && nextCand.wallMetas.length === nextCand.numRows * C * 4 ? nextCand : null;
  const radii = rowRadii(chunks, groupKey(ch));
  for (let k = 0; k < C; k++) {
    const R = radii[k];
    for (let r = 0; r < n; r++) {
      let sw = 0;
      let sum = 0;
      for (let j = -R; j <= R; j++) {
        const rr = r + j;
        let m: Uint8Array;
        let row: number;
        if (rr < 0) {
          if (!prev || prev.numRows - 1 + rr < 0) continue;
          m = prev.wallMetas;
          row = prev.numRows - 1 + rr;
        } else if (rr >= n) {
          if (!next || rr - (n - 1) >= next.numRows) continue;
          m = next.wallMetas;
          row = rr - (n - 1);
        } else {
          m = src;
          row = rr;
        }
        const w = 1 - Math.abs(j) / (R + 1);
        sum += m[(row * C + k) * 4] * w;
        sw += w;
      }
      if (sw <= 0) continue;
      const o = (r * C + k) * 4;
      let t = 1;
      if (!prev && r < R) t = Math.min(t, r / R);
      if (!next && n - 1 - r < R) t = Math.min(t, (n - 1 - r) / R);
      const raw = src[o];
      out[o] = Math.round(raw + (sum / sw - raw) * t);
    }
  }
  return out;
}
