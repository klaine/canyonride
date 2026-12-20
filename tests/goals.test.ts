import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseGoals, createTally, tallyCallout } from '../src/core/Goals';
import { CanyonPath } from '../src/world/CanyonPath';
import { createCanyonTheme } from '../src/world/CanyonTheme';

const call = (t: ReturnType<typeof createTally>, label: string, kind: 'trick' | 'crash' | 'bonus' | 'kill' = 'trick') =>
  tallyCallout(t, { label, kind, points: 0, id: 1, age: 0 });

test('a double flip counts as one trick worth two flips', () => {
  const t = createTally();
  call(t, 'STOMPED DOUBLE BACKFLIP');
  assert.equal(t.flips, 2);
  assert.equal(t.bestJump, 1);
  assert.equal(t.tricksLanded, 1);
  call(t, 'STOMPED 720 SPIN + TRIPLE FRONTFLIP');
  assert.equal(t.spins, 2);
  assert.equal(t.flips, 5);
  assert.equal(t.bestJump, 2);
});

test('shooting goals never ask for more than the main trail offers', () => {
  let checked = 0;
  for (const route of ['descent', 'climb'] as const) {
    for (let i = 0; i < 30; i++) {
      const seed = `RUN-${100 + i * 37}`;
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
      const main = path.encounters.filter((e) => e.branch === 'main');
      const bandits = main.reduce((n, e) => n + e.banditCount, 0) + (path.layout.sections.some((s) => s.type === 'chase') ? 2 : 0);
      const barrels = main.reduce((n, e) => n + e.barrelCount, 0);
      for (const g of chooseGoals(path, 200, true)) {
        if (g.id === 'outlaws' || g.id === 'headshots') assert.ok(g.target <= bandits, `${seed} ${g.id}`);
        if (g.id === 'barrels') assert.ok(g.target <= barrels, `${seed} ${g.id}`);
        if (['outlaws', 'headshots', 'barrels'].includes(g.id)) checked++;
      }
    }
  }
  assert.ok(checked > 0);
});

test('glider grazes are not crashes', () => {
  const t = createTally();
  call(t, 'WING GRAZE!', 'crash');
  call(t, 'BELLY GRAZE', 'crash');
  assert.equal(t.crashes, 0);
  call(t, 'CLIFF IMPACT', 'crash');
  assert.equal(t.crashes, 1);
});
