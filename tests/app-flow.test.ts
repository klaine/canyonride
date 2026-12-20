import test from 'node:test';
import assert from 'node:assert/strict';
import { BigMoments } from '../src/entities/BigMoments';
import type { BigMomentsInput } from '../src/entities/BigMoments';
import type { BikePhysics } from '../src/entities/BikePhysics';

test('BigMoments clears shove and flooded on a rider it stops following', () => {
  const noop = () => {};
  const moments = new BigMoments({
    path: { isCircuit: false, layout: { sections: [], collapsingBridge: null } },
    uniforms: {},
    hooks: { rumble: noop, dustVolume: noop },
    bike: {},
    decks: new Map(),
  } as unknown as BigMomentsInput);
  const a = { lap: 1, shove: 0, flooded: false } as BikePhysics;
  const b = { lap: 1, shove: 0, flooded: false } as BikePhysics;
  moments.update(1 / 60, 0, a);
  // A moment wrote to the leader, then the lead changed
  a.shove = -4;
  a.flooded = true;
  moments.update(1 / 60, 0, b);
  assert.equal(a.shove, 0);
  assert.equal(a.flooded, false);
  b.shove = 3;
  moments.reset();
  assert.equal(b.shove, 0);
});
