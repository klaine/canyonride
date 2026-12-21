import test from 'node:test';
import assert from 'node:assert/strict';
import { createIrregularSeq, fillBiomeDetailRows, seqAt } from '../src/shaders/BiomeDetailData';
import type { CanyonBiomeId } from '../src/world/CanyonTheme';

const BIOMES: CanyonBiomeId[] = ['kaibab', 'vermilion', 'black_gorge', 'bryce', 'painted', 'marble', 'alpine_gorge', 'himalaya'];
const SIZE = 256;

function fill(biome: CanyonBiomeId, extraRows = 0): Float32Array {
  const height = new Float32Array(SIZE * (SIZE + extraRows));
  const feature = new Float32Array(SIZE * (SIZE + extraRows));
  fillBiomeDetailRows(biome, SIZE, height, feature, 0, SIZE + extraRows);
  return height;
}

/** Highest normalised circular autocorrelation of a profile over lags of 1/30 to 1/2 of the tile. */
function maxAutocorrelation(profile: Float64Array): number {
  const n = profile.length;
  let mean = 0;
  for (const v of profile) mean += v;
  mean /= n;
  const p = profile.map((v) => v - mean);
  let e = 0;
  for (const v of p) e += v * v;
  let best = -1;
  for (let lag = Math.ceil(n / 30); lag <= n / 2; lag++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += p[i] * p[(i + lag) % n];
    best = Math.max(best, s / e);
  }
  return best;
}

test('irregular sequences fill the tile with bounded, varied widths and a monotone map', () => {
  for (const count of [3, 8, 14, 29]) {
    const seq = createIrregularSeq(count, 4242 + count, 0.5);
    assert.equal(seq.bounds[0], 0);
    assert.equal(seq.bounds[count], 1);
    let minW = Infinity;
    let maxW = 0;
    for (let i = 0; i < count; i++) {
      const w = (seq.bounds[i + 1] - seq.bounds[i]) * count;
      minW = Math.min(minW, w);
      maxW = Math.max(maxW, w);
    }
    assert.ok(minW > 0.2 && maxW < 3.5, `widths ${minW}..${maxW}`);
    assert.ok(maxW / minW > 1.3, `count ${count}: widths too even (${minW}..${maxW})`);
    let prev = -Infinity;
    for (let t = -1; t <= 2; t += 0.001) {
      const m = seqAt(seq, t).map;
      assert.ok(m >= prev - 1e-9, `map not monotone at ${t}`);
      prev = m;
    }
    assert.ok(Math.abs(seqAt(seq, 0.37 + 1).map - seqAt(seq, 0.37).map - count) < 1e-9);
  }
});

test('biome detail data tiles in v exactly and has no seam in u', () => {
  for (const biome of BIOMES) {
    const h = fill(biome, 2);
    // Rows SIZE and SIZE + 1 are v = 1 and 1 + 1/SIZE: they must repeat rows 0 and 1.
    for (let x = 0; x < SIZE; x++) {
      assert.ok(Math.abs(h[SIZE * SIZE + x] - h[x]) < 1e-5, `${biome}: v seam at x ${x}`);
      assert.ok(Math.abs(h[(SIZE + 1) * SIZE + x] - h[SIZE + x]) < 1e-5, `${biome}: v seam at x ${x}`);
    }
    // Across the u edge the step must look like any other neighbour step.
    let inner = 0;
    let seam = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 1; x < SIZE; x++) inner += Math.abs(h[y * SIZE + x] - h[y * SIZE + x - 1]);
      seam += Math.abs(h[y * SIZE] - h[y * SIZE + SIZE - 1]);
    }
    const ratio = seam / SIZE / (inner / (SIZE * (SIZE - 1)));
    assert.ok(ratio < 2, `${biome}: u seam ${ratio.toFixed(2)}x the mean neighbour step`);
  }
});

test('biome detail lines do not repeat at a fixed spacing inside the tile', () => {
  for (const biome of BIOMES) {
    const h = fill(biome);
    const rows = new Float64Array(SIZE);
    const cols = new Float64Array(SIZE);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        rows[y] += h[y * SIZE + x] / SIZE;
        cols[x] += h[y * SIZE + x] / SIZE;
      }
    }
    // Black Gorge stacks two tiers of basalt columns per tile on purpose; the shader's hex cells break that up.
    if (biome !== 'black_gorge') {
      const r = maxAutocorrelation(rows);
      assert.ok(r < 0.7, `${biome}: bed spacing repeats (row-mean autocorrelation ${r.toFixed(2)})`);
    }
    const c = maxAutocorrelation(cols);
    assert.ok(c < 0.7, `${biome}: vertical lines repeat (column-mean autocorrelation ${c.toFixed(2)})`);
  }
});
