import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCanyonTerrainPayload } from '../src/world/CanyonTerrainKernel';
import { crest, erode, ledgeStair } from '../src/world/MountainShape';

test('erosion leaves flat ground alone, stays bounded and is continuous', () => {
  assert.equal(erode(120, -40, 0, 0, 300, 3), 0);
  let prev = erode(0, 37, 0.6, 0.2, 300, 3);
  for (let x = 0.5; x < 900; x += 0.5) {
    const v = erode(x, 37, 0.6, 0.2, 300, 3);
    assert.ok(Math.abs(v) < 300 * 0.17 * 2.5, `height ${v} at ${x}`);
    assert.ok(Math.abs(v - prev) < 2, `step ${v - prev} at ${x}`);
    prev = v;
  }
});

test('ledges rise from 0 to 1 without going back, and crests peak at zero', () => {
  let prev = 0;
  for (let t = 0; t <= 1; t += 0.01) {
    const v = ledgeStair(t, 4, 0);
    assert.ok(v >= prev - 1e-9);
    prev = v;
  }
  assert.equal(ledgeStair(1, 4, 0), 1);
  assert.ok(Math.abs(crest(0, 0.05) - 1) < 1e-9 && crest(0.4, 0.05) < 0.7);
});

for (const biome of ['himalaya', 'alpine_gorge'] as const) {
  test(`${biome}: range rows do not slide past each other, and chunks still meet`, () => {
    const { chunks } = computeCanyonTerrainPayload('KAIBAB-402', { biome, route: 'descent' });
    let sheared = 0;
    let total = 0;
    chunks.forEach((c, i) => {
      const T = c.totalCols;
      const p = c.positions;
      // The rim, where rows of needles used to stand
      for (const col of [c.outerRidgeCols, T - 1 - c.outerRidgeCols]) {
        for (let r = 1; r < c.numRows; r++) {
          const a = (r * T + col) * 3;
          const b = a - T * 3;
          total++;
          if (Math.abs(p[a] - p[b]) > 4 * Math.abs(p[a + 2] - p[b + 2])) sheared++;
        }
      }
      const next = chunks[i + 1];
      if (next) {
        const o = (c.numRows - 1) * T * 3;
        for (let k = 0; k < T * 3; k++) assert.equal(p[o + k], next.positions[k]);
      }
    });
    assert.ok(sheared / total < 0.04, `${sheared} of ${total} rim rows sheared`);
  });
}
