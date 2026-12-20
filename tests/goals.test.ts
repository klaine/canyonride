import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseGoals, createTally, medalFor, tallyCallout } from '../src/core/Goals';
import * as THREE from 'three';
import { GhostRecorder, GhostRider } from '../src/entities/GhostRider';
import { getRecord, saveGhost, saveRun } from '../src/core/RunRecords';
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

/** A Map-backed window.localStorage; `quota` caps the bytes held so setItem can throw like a full disk. */
function stubStorage(quota = Infinity) {
  const m = new Map<string, string>();
  const bytes = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const ls = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (bytes() - (m.has(k) ? k.length + m.get(k)!.length : 0) + k.length + v.length > quota) throw new Error('quota');
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
  // saveGhost lists keys with Object.keys(localStorage)
  const proxy = new Proxy(ls, { ownKeys: () => [...m.keys()], getOwnPropertyDescriptor: (_t, k) => (m.has(String(k)) ? { enumerable: true, configurable: true, value: m.get(String(k)) } : undefined) });
  (globalThis as unknown as { window: unknown }).window = { localStorage: proxy };
  return m;
}
const dropStorage = () => { delete (globalThis as unknown as { window?: unknown }).window; };

test('chooseGoals gives three defined goals, the same on a second call, for every route kind', () => {
  for (let i = 0; i < 6; i++) {
    const seed = `GOALMATRIX-${i}`;
    const paths: Array<[CanyonPath, boolean]> = [
      [new CanyonPath(seed, createCanyonTheme(seed), 'descent', {}), false],
      [new CanyonPath(seed, createCanyonTheme(seed), 'climb', {}), false],
      [new CanyonPath(seed, createCanyonTheme(seed), 'circuit', {}), false],
      [new CanyonPath(seed, createCanyonTheme(seed), 'circuit', { infiniteLaps: true } as never), false],
      [new CanyonPath(seed, createCanyonTheme(seed), 'glider', {}), true],
    ];
    for (const [path, glider] of paths) {
      for (const enemies of [true, false]) {
        const a = chooseGoals(path, 200, enemies, glider ? 12 : 0, glider ? 1 : 0);
        assert.equal(a.length, 3);
        assert.ok(a.every((g) => g !== undefined && g.id));
        assert.deepEqual(a.map((g) => g.id), chooseGoals(path, 200, enemies, glider ? 12 : 0, glider ? 1 : 0).map((g) => g.id));
      }
    }
  }
});

test('medals follow goals done and only count on a finish', () => {
  assert.deepEqual([0, 1, 2, 3, 5].map((n) => medalFor(n, true)), ['none', 'bronze', 'silver', 'gold', 'gold']);
  assert.equal(medalFor(3, false), 'none');
});

test('pushCallout pays the combo multiplier only when asked to', async () => {
  const { TrickSystem } = await import('../src/entities/TrickSystem');
  const t = new TrickSystem();
  t.multiplier = 3;
  t.pushCallout('BONUS', 100, 'bonus', false);
  assert.equal(t.score, 0);
  assert.equal(t.pushCallout('BONUS', 100, 'bonus', true), 300);
  assert.equal(t.score, 300);
});

test('saveRun folds records: medals never downgrade, best time and score keep the best', () => {
  stubStorage();
  try {
    saveRun('k', { time: 90, score: 500, medal: 'gold' }, 1);
    const r = saveRun('k', { time: 100, score: 900, medal: 'bronze' }, 2);
    assert.equal(r.record.medal, 'gold');
    assert.equal(r.record.bestTime, 90);
    assert.equal(r.record.bestScore, 900);
    assert.equal(r.newBestTime, false);
    assert.equal(r.newBestScore, true);
    const wiped = saveRun('k', { time: null, score: 0, medal: 'none' }, 3);
    assert.equal(wiped.record.bestTime, 90);
    assert.equal(getRecord('k')?.medal, 'gold');
  } finally { dropStorage(); }
});

test('saveGhost keeps the newest 8 ghosts and still stores the new one on a full disk', () => {
  const m = stubStorage();
  try {
    for (let i = 0; i < 12; i++) {
      saveRun(`g${i}`, { time: 10, score: 0, medal: 'none' }, i + 1);
      saveGhost(`g${i}`, 'x'.repeat(20));
    }
    const ghosts = [...m.keys()].filter((k) => k.startsWith('canyonride_ghost_v1:'));
    assert.equal(ghosts.length, 8);
    assert.ok(m.has('canyonride_ghost_v1:g11') && !m.has('canyonride_ghost_v1:g0'));
    // Tight quota: the old ghosts go so the new one fits
    const used = [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
    dropStorage();
    const tight = stubStorage(used + 10);
    for (const [k, v] of m) tight.set(k, v);
    saveRun('new', { time: 10, score: 0, medal: 'none' }, 99);
    saveGhost('new', 'y'.repeat(60));
    assert.ok(tight.has('canyonride_ghost_v1:new'), 'the new ghost must survive a full store');
  } finally { dropStorage(); }
});

test('GhostRider.delta on a circuit is about zero for the recorded lap itself, across the s = 0 seam', () => {
  const L = 1000;
  const fake = { isCircuit: true, totalLength: L, toWorld: () => new THREE.Vector3() } as unknown as ConstructorParameters<typeof GhostRider>[0];
  const rec = new GhostRecorder();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const speed = 40;
  const at = (t: number) => (24 + speed * t) % L; // a lap starts on the line (progress 0) and wraps at s = L
  const times: number[] = [];
  for (let t = 0; t <= 24; t += 0.1) {
    rec.update(t, { s: at(t), d: 0, y: 0, worldQuat: q, branch: 'main', renderPos: pos });
    times.push(t);
  }
  const ghost = new GhostRider(fake, { root: new THREE.Object3D() });
  ghost.load(rec.encode());
  for (const t of [0.5, 5.05, 24 - 0.95 - 0.1, 12, 20]) {
    const d = ghost.delta(t, at(t));
    assert.ok(d !== null && Math.abs(d) < 0.2, `delta at ${t}s was ${d}`);
  }
  ghost.dispose();
});
