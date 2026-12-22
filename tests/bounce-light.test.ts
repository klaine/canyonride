import test from 'node:test';
import assert from 'node:assert/strict';
import { createBounceBaker } from '../src/world/BounceLight';

// A straight 260 m wide canyon along z: the west wall is in shade, the east wall is lit by a low western sun.
const N = 121;
const CELL = 6;
const dem = new Float32Array(N * N);
for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) dem[z * N + x] = Math.abs((x - 60) * CELL) > 130 ? 160 : 0;
const span = (N - 1) * CELL;
const grid = { dem, gw: N, gh: N, minX: -span / 2, minZ: -span / 2, spanX: span, spanZ: span, maxDemY: 160 } as never;
const il = 1 / Math.hypot(1, 1);
const sun = { x: -il, y: il, z: 0 };
const read = (b: Int8Array) => ({ x: b[0] / 127, y: b[1] / 127, len: Math.hypot(b[0], b[1], b[2]) / 127, w: b[3] });

test('the scan bake lights a shaded wall from the sunlit cliff across a wide canyon', () => {
  const p = new Float32Array([-118, 110, 0]);
  const scan = read(createBounceBaker(grid, sun, 1, true)(p));
  const rings = read(createBounceBaker(grid, sun, 1)(p));
  assert.equal(scan.w, -127);
  assert.ok(scan.x > 0.05, `light should come from the east wall, got x ${scan.x}`);
  assert.ok(scan.len > rings.len, `scan ${scan.len} vs rings ${rings.len}`);
});

test('without sun the scan bake is dark', () => {
  assert.equal(read(createBounceBaker(grid, sun, 0, true)(new Float32Array([-118, 110, 0]))).len, 0);
});
