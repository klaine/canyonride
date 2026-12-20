import test from 'node:test';
import assert from 'node:assert/strict';
import { MUTATORS, dailyMutator, mutatorSuffix, parseMutators, scoreMultiplier } from '../src/core/Mutators';
import { advanceDaily, sanitizeDaily } from '../src/core/RunRecords';

test('the default record key is untouched when no mutator is on', () => {
  assert.equal(mutatorSuffix([]), '');
  assert.equal(scoreMultiplier([]), 1);
});

test('mutator sets spell the same key in any order and drop junk', () => {
  assert.deepEqual(parseMutators('pacifist,GLASS,bogus,glass'), ['glass', 'pacifist']);
  assert.equal(mutatorSuffix(parseMutators('pacifist,glass')), '|glass+pacifist');
  assert.deepEqual(parseMutators('["lowgrav","timeattack"]'), ['timeattack', 'lowgrav']);
  assert.deepEqual(parseMutators('[oops'), []);
  assert.deepEqual(parseMutators(null), []);
});

test('score multipliers stack', () => {
  assert.equal(scoreMultiplier(['glass', 'pacifist']), 1.5 * 1.3);
  assert.equal(scoreMultiplier(['lowgrav']), 1);
});

test('the daily mutator is a pure function of the date seed', () => {
  assert.equal(dailyMutator('DAILY-2026-12-20'), dailyMutator('DAILY-2026-12-20'));
  const picks = new Set<string>();
  for (let day = 1; day <= 28; day++) picks.add(dailyMutator(`DAILY-2026-02-${String(day).padStart(2, '0')}`));
  assert.ok(picks.size >= 3, 'a month of days should not repeat one rule');
  assert.ok(dailyMutator('DAILY-2026-12-20') !== undefined && MUTATORS.some((m) => m.id === dailyMutator('DAILY-2026-12-20')));
});

test('old daily saves load with the new fields filled in', () => {
  assert.deepEqual(sanitizeDaily({ lastDay: '2026-12-19', streak: 4 }), {
    lastDay: '2026-12-19', streak: 4, bestStreak: 4, mutatorsCleared: 0,
  });
  assert.deepEqual(sanitizeDaily(null), { lastDay: '', streak: 0, bestStreak: 0, mutatorsCleared: 0 });
  assert.equal(sanitizeDaily({ streak: -3, bestStreak: 'x' }).streak, 0);
});

test('finishing the daily extends the streak, counts the cleared twist, and a repeat is a no-op', () => {
  const day1 = new Date('2026-12-19T10:00:00Z');
  const day2 = new Date('2026-12-20T23:00:00Z');
  const a = advanceDaily(sanitizeDaily(null), day1, true);
  assert.deepEqual(a, { lastDay: '2026-12-19', streak: 1, bestStreak: 1, mutatorsCleared: 1 });
  assert.equal(advanceDaily(a, day1, true), a);
  const b = advanceDaily(a, day2, false);
  assert.deepEqual(b, { lastDay: '2026-12-20', streak: 2, bestStreak: 2, mutatorsCleared: 1 });
  const lapsed = advanceDaily(b, new Date('2026-12-25T08:00:00Z'), true);
  assert.deepEqual(lapsed, { lastDay: '2026-12-25', streak: 1, bestStreak: 2, mutatorsCleared: 2 });
});
