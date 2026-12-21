import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCanyonTerrainPayload } from '../src/world/CanyonTerrainKernel';
import { computeWallFlatOffsets, WALL_FLAT_MAX_M, type WallFlatChunk } from '../src/world/WallFlatten';

// aWallFlat: offset of each terrain vertex from the wall smoothed down the canyon. The rock shader reads far strata
// contacts on that smoothed wall, so the offsets must cancel row-to-row jogs, leave a smooth wall alone, and agree
// on both sides of every chunk seam (or the far colour would tear there).

/** A vertical wall facing -x: rows step 2 m in z, columns 18 m in y, x = wallX(row). */
function wallChunk(rows: number, row0: number, wallX: (row: number) => number): WallFlatChunk {
  const cols = 6;
  const positions = new Float32Array(rows * cols * 3);
  const normals = new Float32Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const o = (r * cols + k) * 3;
      positions[o] = wallX(row0 + r);
      positions[o + 1] = k * 18;
      positions[o + 2] = (row0 + r) * 2;
      normals[o] = -1;
    }
  }
  return { sStart: row0 * 2, sEnd: (row0 + rows - 1) * 2, numRows: rows, totalCols: cols, positions, normals };
}

test('A smooth wall has no offset; a jogged wall is offset by its jogs, seams agree', () => {
  const flat = [wallChunk(30, 0, () => 50), wallChunk(30, 29, () => 50)];
  for (let i = 0; i < flat.length; i++) {
    for (const v of computeWallFlatOffsets(flat, i)) assert.ok(Math.abs(v) < 1e-4);
  }
  // 20 m blocks (10 rows) alternately 8 m proud of the wall: offsets point the proud blocks out (+, toward -x)
  const jog = (row: number) => (Math.floor(row / 10) % 2 === 0 ? 50 : 42);
  const chunks = [wallChunk(40, 0, jog), wallChunk(40, 39, jog), wallChunk(40, 78, jog)];
  const mid = computeWallFlatOffsets(chunks, 1);
  const cols = chunks[1].totalCols;
  for (let r = 0; r < 40; r++) {
    const d = mid[r * cols + 2];
    const proud = jog(39 + r) === 42;
    const inner = (39 + r) % 10 >= 3 && (39 + r) % 10 <= 6;
    if (inner) assert.ok(proud ? d > 1 : d < -1, `row ${r}: ${d}`);
    assert.ok(Math.abs(d) <= WALL_FLAT_MAX_M);
  }
  const first = computeWallFlatOffsets(chunks, 0);
  const last = computeWallFlatOffsets(chunks, 2);
  for (let k = 0; k < cols; k++) {
    assert.ok(Math.abs(first[39 * cols + k] - mid[k]) < 1e-4, 'seam 0|1');
    assert.ok(Math.abs(mid[39 * cols + k] - last[k]) < 1e-4, 'seam 1|2');
  }
  // Open ends (no neighbour) taper to 0
  for (let k = 0; k < cols; k++) {
    assert.equal(first[k], 0);
    assert.equal(last[39 * cols + k], 0);
  }
});

test('Terrain payload: offsets are finite, bounded and equal on both sides of every chunk seam', () => {
  for (const [seed, opts] of [
    ['KAIBAB-402', {}],
    ['KAIBAB-402', { route: 'circuit', circuitArchetype: 'mesa_ring' }],
  ] as const) {
    const payload = computeCanyonTerrainPayload(seed, opts);
    const chunks = payload.chunks;
    const offsets = chunks.map((_, i) => computeWallFlatOffsets(chunks, i));
    let seams = 0;
    let big = 0;
    for (let i = 0; i < chunks.length; i++) {
      const a = chunks[i];
      for (const v of offsets[i]) {
        assert.ok(Number.isFinite(v) && Math.abs(v) <= WALL_FLAT_MAX_M);
        if (Math.abs(v) > 2) big++;
      }
      // Any two chunks that share a row of vertices must agree on its offsets
      const j = (i + 1) % chunks.length;
      const b = chunks[j];
      if (j === i || a.totalCols !== b.totalCols) continue;
      const C = a.totalCols;
      const offA = (a.numRows - 1) * C;
      let same = true;
      for (let k = 0; k < C * 3 && same; k++) same = a.positions[offA * 3 + k] === b.positions[k];
      if (!same) continue;
      seams++;
      for (let k = 0; k < C; k++) {
        assert.ok(Math.abs(offsets[i][offA + k] - offsets[j][k]) < 1e-3, `${seed} seam ${i}|${j} col ${k}`);
      }
    }
    assert.ok(seams > 0, `${seed}: no shared seams found`);
    assert.ok(big > 0, `${seed}: walls have no jogs at all?`);
  }
});
