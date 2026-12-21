import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanyonTheme, type CanyonCustomOptions } from '../src/world/CanyonTheme';
import { SeededRandom } from '../src/core/SeededRandom';
import { createTalusFill, findTalusContacts, talusApronFill, TALUS_COT } from '../src/world/TalusAprons';

// Talus aprons fill in front of the wall below hard-over-soft contacts without ever making it overhang.
const CANYONS: [string, CanyonCustomOptions][] = [
  ['KAIBAB-402', {}],
  ['BRYCE-77', { biome: 'bryce' }],
  ['VERM-3', { biome: 'vermilion' }],
  ['PAINT-8', { biome: 'painted' }],
  ['MARB-2', { biome: 'marble' }],
  ['BASALT-31', { biome: 'black_gorge' }],
];
const SPAN = 595;

test('talus contacts: every canyon column has some, each a hard unit over a softer one', () => {
  for (const [seed, opts] of CANYONS) {
    const theme = createCanyonTheme(seed, opts);
    const contacts = findTalusContacts(theme.formations, SPAN);
    assert.ok(contacts.length >= 1, `${seed}: no hard-over-soft contact`);
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      if (i > 0) assert.ok(c.hM > contacts[i - 1].hM, `${seed}: contacts out of order`);
      assert.ok(c.capM >= 6 && c.softM >= 4 && c.fillM > 0 && c.coverM > 0, `${seed}: degenerate contact`);
      assert.ok(c.strength > 0 && c.strength <= 1);
    }
  }
  // The canonical Grand Canyon column sheds aprons under the Coconino and the Kaibab cap
  const kaibab = findTalusContacts(createCanyonTheme('KAIBAB-402', {}).formations, SPAN);
  assert.ok(kaibab.some((c) => Math.abs(c.hM / SPAN - 0.78) < 0.03), 'no apron under the Coconino');
});

test('talus apron fill keeps every wall profile monotonic (no overhang) and inside its limits', () => {
  const contacts = findTalusContacts(createCanyonTheme('KAIBAB-402', {}).formations, SPAN);
  const rng = new SeededRandom('talus-test');
  const out = createTalusFill();
  for (let trial = 0; trial < 40; trial++) {
    // A random rising wall profile: cliffs (steep), slopes (gentle) and near-vertical soft walls
    const knots: number[] = [0];
    for (let k = 1; k <= 60; k++) knots.push(knots[k - 1] + rng.range(0, 1) * rng.range(0, 2.2) * 10);
    const posAt = (h: number) => {
      const f = Math.max(0, Math.min(59.999, h / 10));
      const i = Math.floor(f);
      return knots[i] + (knots[i + 1] - knots[i]) * (f - i);
    };
    const gully = rng.range(0, 1);
    const floor = rng.chance(0.5) ? -Infinity : rng.range(0, 300);
    let prev = -Infinity;
    for (let h = 0; h < 600; h += 0.5) {
      const x = posAt(h);
      talusApronFill(contacts, h, x, gully, posAt, out, floor);
      assert.ok(out.fill >= 0 && out.mask >= 0 && out.mask <= 1);
      assert.ok(out.fill <= Math.max(...contacts.map((c) => c.fillM)) * 1.9 + 1e-9, 'fill above the cap');
      if (h <= floor) assert.equal(out.fill, 0, 'fill below the floor');
      for (const c of contacts) {
        if (h > c.hM + c.coverM * 1.8 + 1e-9 && h < c.hM + c.coverM * 1.8 + 2) {
          // just above the highest cover, only another contact can fill
          assert.ok(contacts.some((o) => o !== c && h <= o.hM + o.coverM * 1.8) || out.fill === 0);
        }
      }
      const xNew = x - out.fill;
      assert.ok(xNew >= prev - 1e-6, `trial ${trial}: overhang at h ${h} (${xNew} < ${prev})`);
      prev = xNew;
    }
  }
  assert.ok(TALUS_COT > 1.45 && TALUS_COT < 1.5);
});

test('talus apron column cache gives the uncached fill and reads the profile once per contact', () => {
  const contacts = findTalusContacts(createCanyonTheme('KAIBAB-402', {}).formations, SPAN);
  let calls = 0;
  const posAt = (h: number) => {
    calls++;
    return h < 300 ? h * 0.9 : 270 + (h - 300) * 0.15;
  };
  const plain = createTalusFill();
  const cachedFill = createTalusFill();
  cachedFill.column = 7;
  let cachedCalls = 0;
  for (let h = 0; h < 600; h += 1) {
    talusApronFill(contacts, h, posAt(h), 0.4, posAt, plain);
    const before = calls;
    talusApronFill(contacts, h, posAt(h), 0.4, posAt, cachedFill);
    cachedCalls += calls - before - 1;
    assert.equal(cachedFill.fill, plain.fill);
    assert.equal(cachedFill.mask, plain.mask);
  }
  assert.ok(cachedCalls <= contacts.length * 2, `profile read ${cachedCalls} times`);
});
