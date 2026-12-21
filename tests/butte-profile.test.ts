import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanyonTheme, type CanyonCustomOptions } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { createStrataColumn, computeStrataDipOffset } from '../src/world/StrataProfile';
import { BUTTE_TOE_SCALE, buildButteProfile } from '../src/world/ButteProfile';

// Far horizon buttes: lathe rings on the column's contacts, a skirt at the foot, no fold, within the old footprint.
const WORLDS: [string, CanyonCustomOptions][] = [
  ['KAIBAB-402', {}],
  ['BRYCE-77', { biome: 'bryce' }],
  ['VERM-3', { biome: 'vermilion' }],
  ['PAINT-8', { biome: 'painted' }],
  ['MARB-2', { biome: 'marble' }],
  ['BASALT-31', { biome: 'black_gorge' }],
];
// (height, rBot, topRatio) spanning the mesa styles (spire, butte, mesa, sub-butte)
const SHAPES: [number, number, number][] = [
  [745, 210, 0.45],
  [860, 165, 0.38],
  [700, 540, 0.7],
  [400, 135, 0.44],
  [790, 500, 0.54],
];

test('butte lathe: ordered rings, stepped stack inside the old footprint, contacts held by ring pairs', () => {
  for (const [seed, opts] of WORLDS) {
    const theme = createCanyonTheme(seed, opts);
    const col = createStrataColumn(theme.formations, seed);
    const path = new CanyonPath(seed, theme, opts.route);
    const spanM = Math.max(180, path.strataMaxY);
    for (const [h, rBot, ratio] of SHAPES) {
      for (const skirtFrac of [0.1, 0.25]) {
        const dipCentre = computeStrataDipOffset(1234, -987);
        const p = buildButteProfile({
          height: h,
          rBot,
          rTop: rBot * ratio,
          skirtFrac,
          baseY: -10,
          dipCentre,
          spanM,
          formations: col.formations,
          hardnessAt: (t) => col.sampleFormationHardness(t),
          seed: h * 0.01 + rBot,
        });
        const label = `${seed} h${h} r${rBot} skirt${skirtFrac}`;
        assert.ok(p.y.length <= 30, `${label}: ${p.y.length} rings (budget 30)`);
        assert.ok(p.y[0] < 0, `${label}: toe ring buried`);
        for (let j = 1; j < p.y.length; j++) {
          assert.ok(p.y[j] > p.y[j - 1] + 1.0, `${label}: rings ordered at ${j}`);
          assert.ok(p.r[j] <= p.r[j - 1] + 1e-9, `${label}: radius never grows upward at ${j}`);
          assert.ok(p.r[j] > 0, `${label}: radius positive`);
        }
        assert.ok(p.r[1] <= rBot * BUTTE_TOE_SCALE + 1e-9, `${label}: toe within ${BUTTE_TOE_SCALE} x rBot`);
        // Some of the cliff stack steps back: the stack is not a cylinder
        const stack = [...p.y.keys()].filter((j) => p.stack[j] > 0);
        assert.ok(p.r[stack[0]] - p.r[stack[stack.length - 2]] > rBot * 0.08, `${label}: stack retreats`);
        // Major contacts in the stack range get a ring 2 m either side (budget permitting; cap partings take the rest)
        let pairs = 0;
        for (let i = 1; i < col.formations.length; i++) {
          if (Math.abs(col.formations[i].hardness - col.formations[i - 1].hardness) < 0.25) continue;
          const yc = col.formations[i].t0 * spanM - dipCentre + 10;
          if (yc < p.skirtH + 6 || yc > h - 6) continue;
          const below = [...p.y].some((y) => Math.abs(y - (yc - 2)) < 1e-6);
          const above = [...p.y].some((y) => Math.abs(y - (yc + 2)) < 1e-6);
          if (below && above) pairs++;
        }
        assert.ok(pairs * 2 <= p.contactRings, `${label}: contact rings sit on contacts (or cap partings)`);
        assert.ok(pairs > 0 || p.contactRings > 0, `${label}: at least one edge held by a ring pair`);
      }
    }
  }
});
