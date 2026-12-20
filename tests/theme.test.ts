import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanyonTheme } from '../src/world/CanyonTheme';

test('auto time of day varies per seed but keeps the signature time most often', () => {
  const counts = new Map<string, number>();
  let kaibab = 0;
  for (let i = 0; i < 400; i++) {
    const t = createCanyonTheme(`TOD-${i}`, { biome: 'kaibab' });
    counts.set(t.timeOfDayId, (counts.get(t.timeOfDayId) ?? 0) + 1);
    if (t.timeOfDayId === 'golden') kaibab++;
    assert.equal(createCanyonTheme(`TOD-${i}`, { biome: 'kaibab' }).timeOfDayId, t.timeOfDayId);
  }
  assert.equal(counts.size, 5);
  assert.ok(kaibab > 400 * 0.4 && kaibab < 400 * 0.7, `golden share ${kaibab}`);
});

test('canonical seed stays golden and explicit time wins', () => {
  assert.equal(createCanyonTheme('KAIBAB-402').timeOfDayId, 'golden');
  assert.equal(createCanyonTheme('TOD-1', { biome: 'vermilion', timeOfDay: 'dawn' }).timeOfDayId, 'dawn');
});

test('biome display names do not bake in a time of day', () => {
  for (const biome of ['vermilion', 'bryce'] as const) {
    assert.doesNotMatch(createCanyonTheme('X-1', { biome }).displayName, /SUNSET|DAWN/);
  }
});
