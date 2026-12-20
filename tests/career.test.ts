import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAREER_KEY, activeLiveryId, addRun, createCareer, loadCareer, saveCareer, sanitizeCareer,
  unlockedLiveryIds, type RunStats,
} from '../src/core/Career';

const run = (o: Partial<RunStats> = {}): RunStats => ({
  won: true, gold: false, metres: 2000, flips: 0, spins: 0, gaps: 0, headshots: 0, barrels: 0,
  rings: 0, bestMultiplier: 1, ...o,
});

function memoryStore(initial?: string) {
  let v = initial ?? null;
  return { getItem: () => v, setItem: (_k: string, x: string) => void (v = x), peek: () => v };
}

test('addRun accumulates and reports newly unlocked liveries once', () => {
  const c = createCareer();
  for (let i = 0; i < 9; i++) assert.equal(addRun(c, run()).length, 0);
  assert.deepEqual(addRun(c, run()).map((u) => u.id), ['dune']);
  assert.equal(addRun(c, run()).length, 0);
  assert.equal(c.finishes, 11);
  assert.equal(c.metres, 22000);
  assert.deepEqual(addRun(c, run({ flips: 200, streak: 7 })).map((u) => u.id).sort(), ['aurora', 'nightfall']);
});

test('a wipe-out counts as a run but not a finish', () => {
  const c = createCareer();
  addRun(c, run({ won: false, metres: -5 }));
  assert.equal(c.runs, 1);
  assert.equal(c.finishes, 0);
  assert.equal(c.metres, 0);
});

test('corrupt or hostile storage falls back to a fresh career', () => {
  assert.deepEqual(loadCareer(memoryStore('{nope')), createCareer());
  assert.deepEqual(loadCareer(null), createCareer());
  const c = sanitizeCareer({ runs: -3, finishes: 'x', gold: 4, livery: 'gilt', flips: NaN });
  assert.equal(c.runs, 0);
  assert.equal(c.finishes, 0);
  assert.equal(c.gold, 4);
  assert.equal(c.flips, 0);
  const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
  assert.deepEqual(loadCareer(throwing), createCareer());
  assert.doesNotThrow(() => saveCareer(createCareer(), throwing));
});

test('save then load round-trips and a locked livery is never active', () => {
  const store = memoryStore();
  const c = createCareer();
  c.livery = 'gilt';
  assert.equal(activeLiveryId(c), 'classic');
  c.gold = 5;
  assert.equal(activeLiveryId(c), 'gilt');
  saveCareer(c, store);
  assert.ok(store.peek()?.includes('gold'));
  assert.deepEqual(loadCareer(store), c);
  assert.deepEqual(unlockedLiveryIds(c), ['gilt']);
  assert.equal(CAREER_KEY, 'canyonride_career_v1');
});
