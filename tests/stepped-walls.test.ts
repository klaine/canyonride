import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCanyonTerrainPayload,
  createHeroBedProfile,
  heroCliffSlabDisplacement,
  type CanyonTerrainPayload,
} from '../src/world/CanyonTerrainKernel';
import { createCanyonTheme, type CanyonCustomOptions } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { computeStrataDipOffset } from '../src/world/StrataProfile';
import { createSteppedWallProfile, steppedColumnFractions, steppedRun } from '../src/world/SteppedWalls';

// Kaibab walls step with the strata: hard units are cliffs, soft units are benches, on mesh columns that follow
// the contacts, and no wall overhangs (terrain queries treat it as a heightfield).

const SPAN = 595;
const kaibab = createCanyonTheme('KAIBAB-402', { biome: 'kaibab' }).formations;

test('a stepped run rises with height, reaches its span and keeps cliffs steep', () => {
  const p = createSteppedWallProfile(kaibab, SPAN);
  for (const [h0, h1, span] of [[60, 560, 260], [300, 590, 150], [20, 200, 90]]) {
    let prev = 0;
    for (let h = h0; h <= h1; h += 0.5) {
      const x = steppedRun(p, h, h0, h1, span, true);
      assert.ok(x >= prev - 1e-9, `falls back at ${h}`);
      prev = x;
    }
    assert.ok(Math.abs(prev - span) < 1e-6, `ends at ${prev}, not ${span}`);
  }
  // Redwall (t 0.37-0.53) against Hermit (0.70-0.78)
  const at = (t: number) => steppedRun(p, t * SPAN, 60, 560, 260);
  const cliff = (at(0.52) - at(0.38)) / (0.14 * SPAN);
  const bench = (at(0.775) - at(0.705)) / (0.07 * SPAN);
  assert.ok(cliff < 0.15, `cliff cot ${cliff}`);
  assert.ok(bench > 0.8, `bench cot ${bench}`);
});

test('column fractions stay in order, inside the wall and on the contacts', () => {
  const p = createSteppedWallProfile(kaibab, SPAN);
  const n = p.levels.hM.length;
  const u = new Float64Array(n);
  for (const [base, h] of [[5, 550], [400, 60], [520, 24], [5, 0.5], [5, 40]]) {
    steppedColumnFractions(p.levels, base, h, () => 7, u, 2.5, 0.985);
    let onLevel = 0;
    for (let k = 0; k < n; k++) {
      assert.ok(u[k] > (k ? u[k - 1] : 0) && u[k] <= 0.985 + 1e-9, `base ${base} h ${h} k ${k}: ${u[k]}`);
      if (Math.abs(base + u[k] * h + 7 - p.levels.hM[k]) < 1e-6) onLevel++;
    }
    if (h > 500) assert.ok(onLevel > n * 0.8, `${onLevel}/${n} on their level`);
  }
});

const CASES: [string, CanyonCustomOptions, boolean][] = [
  ['KAIBAB-402', { biome: 'kaibab' }, false],
  ['MESA-17', { biome: 'kaibab' }, false],
  ['KAIBAB-402', { biome: 'kaibab' }, true],
  ['KAIBAB-402', { biome: 'vermilion' }, false],
  ['KAIBAB-402', { biome: 'black_gorge' }, false],
  ['KAIBAB-402', { biome: 'bryce' }, false],
  ['KAIBAB-402', { biome: 'painted' }, false],
  ['KAIBAB-402', { biome: 'marble' }, false],
];

function wallStats(p: CanyonTerrainPayload, seed: string, opts: CanyonCustomOptions) {
  const theme = createCanyonTheme(seed, opts);
  const span = Math.max(180, new CanyonPath(seed, theme, opts.route, {}).strataMaxY);
  const hard: number[] = [], soft: number[] = [];
  let over = 0, quads = 0;
  for (const ch of p.chunks) {
    const P = ch.positions, T = ch.trailInfos, C = ch.totalCols;
    for (let r = 0; r < ch.numRows; r++) {
      // Canyon axis: across the row
      const a = r * C * 3, z = (r * C + C - 1) * 3;
      let ax = P[z] - P[a], az = P[z + 2] - P[a + 2];
      const l = Math.hypot(ax, az);
      ax /= l; az /= l;
      for (let c = 4; c < C - 5; c++) {
        const i = r * C + c, j = i + 1;
        const lat = T[i * 4];
        // Upper walls only: +-1.2 on both ends (the gorge repeats +-1.2 with the sign flipped)
        if (Math.abs(Math.abs(lat) - 1.2) > 1e-3 || T[j * 4] !== lat) continue;
        const left = c < C / 2;
        if (left !== lat < 0) continue;
        const dy = P[j * 3 + 1] - P[i * 3 + 1];
        const rise = left ? -dy : dy;
        if (rise < 4) continue;
        const run = ((P[j * 3] - P[i * 3]) * ax + (P[j * 3 + 2] - P[i * 3 + 2]) * az);
        quads++;
        if (run < -0.5) over++;
        const mid = (k: number) => (P[i * 3 + k] + P[j * 3 + k]) / 2;
        const t = (mid(1) + computeStrataDipOffset(mid(0), mid(2))) / span;
        const u = theme.formations.find((f) => t >= f.t0 && t < f.t1);
        if (!u) continue;
        // The thin recessed partings inside split cliffs (weatherColumn) are not benches
        if (u.hardness <= 0.7 && u.t1 - u.t0 < 0.03) continue;
        (u.hardness > 0.7 ? hard : soft).push(run / rise);
      }
    }
  }
  const med = (v: number[]) => v.sort((x, y) => x - y)[v.length >> 1];
  return { cliff: med(hard), bench: med(soft), over: over / quads, quads, cols: p.chunks[0].totalCols };
}

test('hard units are cliffs, soft units benches, and stepped walls do not overhang', () => {
  for (const [seed, opts, lite] of CASES) {
    const p = computeCanyonTerrainPayload(seed, opts, undefined, lite);
    const st = wallStats(p, seed, opts);
    const at = `${seed}${lite ? ' lite' : ''} ${JSON.stringify(st)}`;
    if (process.env.WALL_STATS) console.log(at);
    assert.ok(st.quads > 5000, at);
    // Painted's clay hills lean back even in the firm bands
    assert.ok(st.cliff < (opts.biome === 'painted' ? 0.65 : 0.4), at);
    // Down to 0.89 where walls wrap a horseshoe (ZION-9)
    assert.ok(st.bench > 0.85, at);
    assert.ok(st.over < 0.01, at);
    for (const ch of p.chunks) {
      const f = ch.farCols!;
      assert.equal(f[0], 0);
      assert.equal(f[f.length - 1], ch.totalCols - 1);
      for (let i = 1; i < f.length; i++) assert.ok(f[i] > f[i - 1]);
    }
  }
});

test('cracks, broken slabs and rills only set the trailside cliff back, and close around a ring', () => {
  for (const mode of ['descent', 'circuit'] as const) {
    const theme = createCanyonTheme('KAIBAB-402', { biome: 'kaibab' });
    const path = new CanyonPath('KAIBAB-402', theme, mode);
    const plain = createHeroBedProfile(theme, 'KAIBAB-402', path.strataMaxY);
    const cut = createHeroBedProfile(theme, 'KAIBAB-402', path.strataMaxY, false, 1, 3);
    const at = (p: typeof cut, s: number, h: number) =>
      heroCliffSlabDisplacement(s, h, path, 1, 'canyon', p, 40, 60, 200 + h).protrusion;
    let deepest = 0;
    for (let s = 0; s < 400; s += 1.7) {
      for (let h = 0.2; h < 30; h += 1.3) {
        const d = at(cut, s, h) - at(plain, s, h);
        assert.ok(d <= 1e-9, `pushes out ${d} at s ${s} h ${h}`);
        if (h < 1.2) assert.ok(Math.abs(d) < 1e-9, `toe moved at s ${s}`);
        deepest = Math.min(deepest, d);
      }
    }
    assert.ok(deepest < -2, `deepest crack ${deepest}`);
    if (path.isRingCanyon) {
      const L = path.canyonLength;
      for (let h = 2; h < 30; h += 3) assert.ok(Math.abs(at(cut, 0, h) - at(cut, L, h)) < 1e-6, `ring seam at h ${h}`);
    }
  }
});
