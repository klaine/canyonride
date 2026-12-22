import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROCK_DEBUG_BITS, parseRockDebugMask } from '../src/shaders/RockDebug';

// `?rockDbg=` ablation bits: each is one bit of its own, every bit is wired into the rock shader, and the
// shader tests no bit the table lacks (AGENTS.md section 6).
test('rock debug bits are distinct single bits, all wired into the rock shader', () => {
  const values = Object.values(ROCK_DEBUG_BITS) as number[];
  assert.equal(new Set(values).size, values.length, 'two names share a bit');
  for (const v of values) {
    assert.ok(v > 0 && v <= 0x40000000 && (v & (v - 1)) === 0, `${v} is not a single bit that fits the int uniform`);
  }
  const src = readFileSync('src/shaders/CanyonRockMaterial.ts', 'utf8');
  const used = new Set<number>();
  for (const m of src.matchAll(/RDBG\((\d+)\)/g)) used.add(Number(m[1]));
  for (const [name, v] of Object.entries(ROCK_DEBUG_BITS)) assert.ok(used.has(v), `${name} (${v}) is never tested by RDBG()`);
  for (const v of used) assert.ok(values.includes(v), `RDBG(${v}) has no entry in ROCK_DEBUG_BITS`);
});

test('rock debug names parse to their bits', () => {
  assert.equal(parseRockDebugMask('trailDustOff'), ROCK_DEBUG_BITS.trailDustOff);
  assert.equal(parseRockDebugMask('grey,flatNormal'), ROCK_DEBUG_BITS.greyAlbedo | ROCK_DEBUG_BITS.flatNormal);
});
