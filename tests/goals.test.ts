import test from 'node:test';
import assert from 'node:assert/strict';
import { createTally, tallyCallout } from '../src/core/Goals';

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
