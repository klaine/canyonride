import test from 'node:test';
import assert from 'node:assert/strict';
import { BANDIT_VARIANTS, banditWeights, mixedHash, pickBanditVariant, type BanditVariant } from '../src/entities/BanditVariants';

test('bandit variant pick is deterministic and starts with a rifleman', () => {
  for (let i = 0; i < 40; i++) {
    assert.equal(
      pickBanditVariant('KAIBAB-402', i, 'kaibab', 'clear'),
      pickBanditVariant('KAIBAB-402', i, 'kaibab', 'clear')
    );
  }
  assert.equal(pickBanditVariant('ANY', 0, 'marble', 'clear'), 'rifle');
});

test('bandit variants are weighted per biome and weather', () => {
  const count = (biome: string, weather: string, kind: BanditVariant): number => {
    let n = 0;
    for (let i = 1; i <= 600; i++) if (pickBanditVariant('SEED-' + (i >> 4), i, biome, weather) === kind) n++;
    return n;
  };
  assert.ok(count('kaibab', 'clear', 'sniper') > count('marble', 'clear', 'sniper'));
  assert.ok(count('kaibab', 'clear', 'sniper') > count('kaibab', 'dust_storm', 'sniper'));
  assert.ok(count('black_gorge', 'clear', 'shotgun') > count('kaibab', 'clear', 'shotgun'));
  assert.ok(banditWeights('kaibab', 'clear').every((w) => w > 0));
  assert.ok(BANDIT_VARIANTS.sniper.range > BANDIT_VARIANTS.rifle.range);
  assert.ok(BANDIT_VARIANTS.shotgun.range < BANDIT_VARIANTS.rifle.range);
});

test('mixedHash spreads sequential keys', () => {
  let low = 0;
  for (let i = 0; i < 200; i++) if (mixedHash('S-skeet-' + i) < 0.5) low++;
  assert.ok(low > 70 && low < 130, `got ${low}`);
});
