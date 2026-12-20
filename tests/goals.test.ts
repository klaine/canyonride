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

test('tally keeps per-moment and high line counts for the new goals', () => {
  const t = createTally();
  call(t, 'OUTRAN THE ROCKSLIDE', 'bonus');
  call(t, 'SURVIVED THE ROCKSLIDE', 'bonus');
  call(t, 'BEAT THE FLOOD', 'bonus');
  call(t, 'RODE OUT THE STORM', 'bonus');
  call(t, 'CLIFF TUNNEL SHORTCUT!', 'bonus');
  call(t, 'GORGE BRIDGE HIGH LINE!', 'bonus');
  assert.equal(t.bigMomentsSurvived, 4);
  assert.equal(t.rockslidesOutrun, 1);
  assert.equal(t.floodsBeaten, 1);
  assert.equal(t.stormsRidden, 1);
  assert.equal(t.highLines, 2);
});

test('goal choice stays deterministic and offers the new goals across seeds', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const seed = `MOMENT-${i}`;
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    const a = chooseGoals(path, 200, true).map((g) => g.id);
    assert.deepEqual(a, chooseGoals(path, 200, true).map((g) => g.id));
    a.forEach((id) => seen.add(id));
  }
  assert.ok(['moment_rockslide', 'moment_flood', 'moment_storm', 'wallride', 'high_line', 'dynamite'].some((id) => seen.has(id)), [...seen].join());
});

test('clay pigeons count as targets, and as mid-air hits when shot airborne', () => {
  const t = createTally();
  call(t, 'CLAY PIGEON', 'bonus');
  call(t, 'AIRBORNE CLAY PIGEON', 'bonus');
  assert.equal(t.targets, 2);
  assert.equal(t.airborneHits, 1);
});

test('manual tricks pay their premium on clean landings only', async () => {
  const { TrickSystem } = await import('../src/entities/TrickSystem');
  const land = (auto: boolean, pitchErr: number) => {
    const t = new TrickSystem();
    t.autoTricks = auto;
    const priv = t as unknown as { jumpRawPoints: number; jumpLabels: string[] };
    priv.jumpRawPoints = 250;
    priv.jumpLabels = ['BACKFLIP'];
    return t.evaluateLanding(0.8, pitchErr, 0);
  };
  const clean = land(false, 0.3);
  const perfect = land(false, 0.05);
  const sketchy = land(false, 0.7);
  assert.equal(clean.grade, 'clean');
  // 250 x1.5 (x1.875 near perfect), then x2 for the multiplier the landing just raised
  assert.equal(clean.pointsAwarded, 750);
  assert.equal(perfect.pointsAwarded, 938);
  assert.equal(sketchy.grade, 'sloppy');
  // Half of the plain 250: a sketchy landing is not paid the manual premium
  assert.equal(sketchy.pointsAwarded, 125);
});

test('the high line calls each of its kickers', async () => {
  const { buildAltPaceNotes } = await import('../src/world/PaceNotes');
  let checked = 0;
  for (const seed of ['KAIBAB-402', 'SEED-11', 'SEED-48', 'BRYCE-77']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    const notes = buildAltPaceNotes(path);
    for (const k of path.kickers.filter((x) => x.branch === 'alt')) {
      checked++;
      assert.ok(notes.some((n) => n.text.startsWith('KICKER') && n.sEnd > k.sStart && n.sStart < k.sStart), `${seed} kicker ${k.id}`);
    }
  }
  assert.ok(checked > 0);
});

test('holding NAC and SUPER together in the air clicks heels once, manual only', async () => {
  const { TrickSystem } = await import('../src/entities/TrickSystem');
  const run = (auto: boolean) => {
    const t = new TrickSystem();
    t.autoTricks = auto;
    const input = { airPitchAxis: 0, steerAxis: 0, whipDir: 0, jumpHeld: false, shift: false, nacHeld: true, supermanHeld: true, controlSensitivity: 1 } as never;
    for (let i = 0; i < 60; i++) t.updateAirborne(1 / 60, 0.2 + i / 60, input, 0, 0, false);
    return t;
  };
  const manual = run(false);
  const priv = manual as unknown as { jumpLabels: string[]; jumpRawPoints: number };
  assert.equal(manual.currentStuntPose, 'heelclicker');
  assert.deepEqual(priv.jumpLabels.filter((l) => l === 'HEEL CLICKER').length, 1);
  assert.equal(priv.jumpRawPoints, 260);
  assert.equal((run(true) as unknown as { jumpLabels: string[] }).jumpLabels.includes('HEEL CLICKER'), false);
});

test('the safe line keeps off washout pit edges wherever the lane has room', () => {
  let total = 0;
  let tight = 0;
  for (const seed of ['SEED-3', 'SEED-10', 'SEED-17', 'SEED-24', 'SEED-31', 'SEED-38']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    for (const h of path.layout.hazards) {
      if (h.kind !== 'washout') continue;
      let clear = Infinity;
      for (let s = Math.ceil(h.s - h.length / 2); s <= h.s + h.length / 2; s++) {
        clear = Math.min(clear, Math.abs(path.safeLine(s) - h.d) - h.halfSpan);
      }
      assert.ok(clear >= 0.3 - 1e-3, `${seed} washout at ${h.s}: ${clear.toFixed(2)} m from the pit`);
      total++;
      if (clear < 0.8) tight++;
    }
  }
  assert.ok(total >= 5, `only ${total} washouts checked`);
  assert.ok(tight / total < 0.3, `${tight} of ${total} washouts still pass within 0.8 m`);
});
