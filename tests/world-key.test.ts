import test from 'node:test';
import assert from 'node:assert/strict';
import { CanyonPath } from '../src/world/CanyonPath';
import { createCanyonTheme, type Route } from '../src/world/CanyonTheme';
import { worldKey, type WorldKeyOptions } from '../src/core/WorldKey';

function pathSignature(seed: string, o: WorldKeyOptions): string {
  const theme = createCanyonTheme(seed, o.customOptions);
  const path = new CanyonPath(seed, theme, o.route, {
    archetype: o.circuitArchetype,
    linearArchetype: o.linearArchetype,
    forgivingGaps: o.forgivingGaps,
    infiniteLaps: o.circuitMode === 'hotlap',
  });
  const mid = path.samples[path.samples.length >> 1];
  return JSON.stringify([
    theme.biomeId,
    theme.timeLabel,
    theme.weatherLabel,
    path.totalLength,
    path.startElevation,
    path.totalLaps,
    path.layout.sections.map((x) => `${x.type}@${Math.round(x.sStart)}`),
    path.bridges.map((b) => `${b.style}@${Math.round(b.sStart)}`),
    path.jumpCrossings.map((j) => j.hasBailout),
    path.stunts.map((s) => s.hasBypass),
    mid ? [Math.round(mid.x), Math.round(mid.z), Math.round(mid.y)] : null,
  ]);
}

test('world key changes whenever an option changes the world the path builds', () => {
  const routes: Route[] = ['descent', 'climb', 'circuit', 'glider'];
  const flips: Array<(o: WorldKeyOptions) => WorldKeyOptions> = [
    (o) => ({ ...o, forgivingGaps: !o.forgivingGaps }),
    (o) => ({ ...o, linearArchetype: 'stunt_canyon' }),
    (o) => ({ ...o, circuitArchetype: 'mesa_ring' }),
    (o) => ({ ...o, circuitMode: 'hotlap' }),
    (o) => ({ ...o, customOptions: { biome: 'himalaya' } }),
  ];
  for (const seed of ['KAIBAB-402', 'LIFE-2']) {
    for (const route of routes) {
      const base: WorldKeyOptions = {
        route,
        linearArchetype: 'auto',
        circuitArchetype: 'auto',
        circuitMode: 'race',
        forgivingGaps: false,
        customOptions: {},
      };
      const baseSig = pathSignature(seed, base);
      for (const flip of flips) {
        const next = flip(base);
        if (pathSignature(seed, next) !== baseSig) {
          assert.notEqual(worldKey(seed, next), worldKey(seed, base), `${seed} ${route} ${JSON.stringify(next)}`);
        }
      }
    }
  }
});

test('world key keeps the keys existing records were saved under', () => {
  const o: WorldKeyOptions = {
    route: 'glider',
    linearArchetype: 'auto',
    circuitArchetype: 'auto',
    circuitMode: 'race',
    forgivingGaps: false,
    customOptions: {},
  };
  assert.equal(worldKey('LIFE-2', o), 'LIFE-2|glider|auto|auto|auto');
  assert.equal(worldKey('LIFE-2', { ...o, route: 'descent' }), 'LIFE-2|auto|strict|auto|auto|auto');
  assert.equal(
    worldKey('LIFE-2', { ...o, route: 'circuit', circuitMode: 'hotlap' }),
    'LIFE-2|circuit|hotlap|auto|strict|auto|auto|auto'
  );
});
