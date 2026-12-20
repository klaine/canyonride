import test from 'node:test';
import assert from 'node:assert/strict';
import { MUTATORS, dailyMutator, mutatorSuffix, parseMutators, scoreMultiplier } from '../src/core/Mutators';
import { advanceDaily, dailyRoute, finishDaily, getDaily, dailyStatus, sanitizeDaily, type DailyProgress } from '../src/core/RunRecords';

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
    lastDay: '2026-12-19', streak: 4, bestStreak: 4, mutatorsCleared: 0, freezes: 0,
  });
  assert.deepEqual(sanitizeDaily(null), { lastDay: '', streak: 0, bestStreak: 0, mutatorsCleared: 0, freezes: 0 });
  assert.equal(sanitizeDaily({ streak: -3, bestStreak: 'x' }).streak, 0);
});

test('finishing the daily extends the streak, counts the cleared twist, and a repeat is a no-op', () => {
  const day1 = new Date('2026-12-19T10:00:00Z');
  const day2 = new Date('2026-12-20T23:00:00Z');
  const a = advanceDaily(sanitizeDaily(null), day1, true);
  assert.deepEqual(a, { lastDay: '2026-12-19', streak: 1, bestStreak: 1, mutatorsCleared: 1, freezes: 0 });
  assert.equal(advanceDaily(a, day1, true), a);
  const b = advanceDaily(a, day2, false);
  assert.deepEqual(b, { lastDay: '2026-12-20', streak: 2, bestStreak: 2, mutatorsCleared: 1, freezes: 0 });
  const lapsed = advanceDaily(b, new Date('2026-12-25T08:00:00Z'), true);
  assert.deepEqual(lapsed, { lastDay: '2026-12-25', streak: 1, bestStreak: 2, mutatorsCleared: 2, freezes: 0 });
});

const prog = (o: Partial<DailyProgress>): DailyProgress => ({
  lastDay: '2026-12-10', streak: 3, bestStreak: 3, mutatorsCleared: 0, freezes: 0, ...o,
});

test('one missed day is covered by a freeze, two are not', () => {
  const missedOne = new Date('2026-12-12T09:00:00Z');
  assert.equal(dailyStatus(prog({}), missedOne).streak, 0);
  const held = dailyStatus(prog({ freezes: 1 }), missedOne);
  assert.equal(held.streak, 3);
  assert.equal(held.freezePending, true);
  assert.equal(dailyStatus(prog({ freezes: 2 }), new Date('2026-12-13T09:00:00Z')).streak, 0);
  const done = advanceDaily(prog({ freezes: 1 }), missedOne, false);
  assert.equal(done.streak, 4);
  assert.equal(done.freezes, 0);
});

test('a seventh straight day earns a freeze, capped at two', () => {
  const day7 = advanceDaily(prog({ streak: 6, lastDay: '2026-12-19' }), new Date('2026-12-20T09:00:00Z'), false);
  assert.equal(day7.streak, 7);
  assert.equal(day7.freezes, 1);
  const capped = advanceDaily(prog({ streak: 13, lastDay: '2026-12-19', freezes: 2 }), new Date('2026-12-20T09:00:00Z'), false);
  assert.equal(capped.freezes, 2);
});

test('the daily route follows the weekday, the same for everyone', () => {
  const kinds = new Set<string>();
  for (let d = 13; d <= 19; d++) kinds.add(dailyRoute(new Date(`2026-12-${d}T12:00:00Z`)));
  assert.deepEqual([...kinds].sort(), ['circuit', 'climb', 'descent', 'glider']);
  assert.equal(dailyRoute(new Date('2026-12-20T00:00:00Z')), 'descent');
  assert.equal(dailyRoute(new Date('2026-12-16T23:59:59Z')), 'circuit');
});

function withStorage(initial: Record<string, string>, body: () => void): void {
  const m = new Map(Object.entries(initial));
  const w = globalThis as unknown as { window?: unknown };
  w.window = { localStorage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } };
  try { body(); } finally { delete w.window; }
}

test('the daily streak survives a save, a reload and the UTC midnight edge', () => {
  withStorage({}, () => {
    const late = new Date('2026-12-19T23:59:59Z');
    const early = new Date('2026-12-20T00:00:01Z');
    assert.equal(getDaily(late).streak, 0);
    finishDaily(late, true);
    assert.equal(getDaily(late).doneToday, true);
    const next = getDaily(early);
    assert.equal(next.doneToday, false);
    assert.equal(next.streak, 1);
    assert.equal(finishDaily(early, false).streak, 2);
    assert.equal(getDaily(new Date('2026-12-22T12:00:00Z')).streak, 0, 'a missed day with no freeze ends it');
  });
});

test('an old-format daily save in storage loads with defaults, and garbage is ignored', () => {
  withStorage({ canyonride_daily_v1: JSON.stringify({ lastDay: '2026-12-19', streak: 4 }) }, () => {
    const d = getDaily(new Date('2026-12-20T09:00:00Z'));
    assert.deepEqual([d.streak, d.bestStreak, d.freezes, d.mutatorsCleared], [4, 4, 0, 0]);
  });
  withStorage({ canyonride_daily_v1: '{broken' }, () => {
    assert.equal(getDaily(new Date('2026-12-20T09:00:00Z')).streak, 0);
  });
});

test('the daily mutator differs across a 30-day window and repeats for the same date', () => {
  const picks = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const day = new Date(Date.UTC(2026, 10, 25 + i)).toISOString().slice(0, 10);
    picks.add(dailyMutator(`DAILY-${day}`));
    assert.equal(dailyMutator(`DAILY-${day}`), dailyMutator(`DAILY-${day}`));
  }
  assert.ok(picks.size >= 3);
});
