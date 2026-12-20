import test from 'node:test';
import assert from 'node:assert/strict';
import { mutatorSuffix, parseMutators, scoreMultiplier } from '../src/core/Mutators';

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
