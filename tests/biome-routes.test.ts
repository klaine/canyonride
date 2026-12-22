import test from 'node:test';
import assert from 'node:assert/strict';
import { CanyonPath } from '../src/world/CanyonPath';
import { ROUTE_CHARACTERS } from '../src/world/BiomeRoute';
import { createCanyonTheme, resolveBiomeFromSeed, routeSeed, type CanyonBiomeId, type Route } from '../src/world/CanyonTheme';
import { worldKey, type WorldKeyOptions } from '../src/core/WorldKey';

// A seed keeps its usual route in the biome it draws itself; every other biome picked for it gets a route of its own.

const BIOMES = Object.keys(ROUTE_CHARACTERS) as CanyonBiomeId[];
const build = (seed: string, biome: CanyonBiomeId | 'auto', route: Route) =>
  new CanyonPath(seed, createCanyonTheme(seed, { biome }), route, {});

test('a seed keeps its usual route in its own biome', () => {
  for (const seed of ['ZION-9', 'EVEREST-77', 'LIFE-2']) {
    const own = resolveBiomeFromSeed(seed);
    assert.equal(routeSeed(seed, own), seed);
    const auto = build(seed, 'auto', 'descent').samples.map((p) => p.trailPos.toArray());
    assert.deepEqual(build(seed, own, 'descent').samples.map((p) => p.trailPos.toArray()), auto);
  }
});

test('changing the biome changes the route, on every kind of run', () => {
  for (const route of ['descent', 'climb', 'circuit', 'glider'] as const) {
    const lines = BIOMES.map((biome) => {
      const path = build('KAIBAB-402', biome, route);
      for (const p of path.samples) assert.ok(Number.isFinite(p.trailPos.x + p.trailPos.y + p.trailPos.z + p.curvature), `${biome} ${route}`);
      return path.samples;
    });
    for (let a = 0; a < lines.length; a++) {
      for (let b = a + 1; b < lines.length; b++) {
        const n = Math.min(lines[a].length, lines[b].length);
        let apart = 0;
        for (let i = 0; i < n; i += 10) if (lines[a][i].trailPos.distanceTo(lines[b][i].trailPos) > 25) apart += 10;
        assert.ok(apart > n * 0.5, `${route}: ${BIOMES[a]} and ${BIOMES[b]} are apart on ${apart} of ${n} m`);
      }
    }
  }
});

test('records only move for the routes that changed', () => {
  const o = (biome: CanyonBiomeId | 'auto'): WorldKeyOptions => ({
    route: 'descent', linearArchetype: 'auto', circuitArchetype: 'auto', circuitMode: 'race', forgivingGaps: false,
    customOptions: { biome },
  });
  assert.equal(worldKey('KAIBAB-402', o('kaibab')), 'KAIBAB-402|auto|strict|kaibab|auto|auto');
  assert.equal(worldKey('KAIBAB-402', o('bryce')), 'KAIBAB-402|auto|strict|bryce|auto|auto|route2');
});
