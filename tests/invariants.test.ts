import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SeededRandom } from '../src/core/SeededRandom';
import { TyreGrip } from '../src/entities/TyreGrip';
import { bakeSafeLine } from '../src/world/SafeLine';
import { GhostRecorder, GhostRider } from '../src/entities/GhostRider';
import { createDefaultControlProfile } from '../src/core/ControlBindings';
import { createTally, tallyCallout } from '../src/core/Goals';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { planRun } from '../src/world/RunLayout';

test('SeededRandom is deterministic for identical seeds', () => {
  const a = new SeededRandom('KAIBAB-402');
  const b = new SeededRandom('KAIBAB-402');
  for (let i = 0; i < 16; i++) {
    assert.equal(a.next(), b.next());
  }
});

test('TyreGrip sand & water drag stay well below full braking at top speed', () => {
  const grip = new TyreGrip({ rainIntensity: 0, dustIntensity: 0 });
  const topSpeed = 36.15;
  assert.ok(grip.drag('sand', topSpeed, 0) < 12, 'sand drag must not overpower braking');
  assert.ok(grip.drag('water', topSpeed, 0) < 12, 'water drag must not overpower braking');
  assert.ok(grip.drag('dirt', topSpeed, 0) === 0);
  assert.ok(grip.drag('slickrock', topSpeed, 0) === 0);
});

test('SafeLine ignores minLap > 1 hazards, breached barricades, and wraps circuit seams', () => {
  const ledgeAt = () => ({ halfWidth: 6, wallSide: 0 as const });
  const inactiveOnly = [
    { id: 1, kind: 'boulder' as const, s: 25, d: 0, halfSpan: 1.5, length: 2, height: 1.5, minLap: 2 },
    { id: 2, kind: 'barricade' as const, s: 50, d: 0, halfSpan: 2, length: 2, height: 2, breachId: 7 },
  ];
  const clearLine = bakeSafeLine(100, ledgeAt, inactiveOnly, true, new Set([7]));
  assert.ok(Math.abs(clearLine[25]) < 0.01, 'Lap-2 boulder should not deflect Lap-1 safe line');
  assert.ok(Math.abs(clearLine[50]) < 0.01, 'Breached barricade should not deflect safe line');

  const seamLine = bakeSafeLine(
    100,
    ledgeAt,
    [{ id: 3, kind: 'boulder' as const, s: 99, d: 0, halfSpan: 1.8, length: 4, height: 1.5 }],
    true
  );
  assert.ok(Math.abs(seamLine[1]) > 1.0, 'Circuit seam wraparound must dodge boulder sitting at s=99');
});

test('GhostRecorder v2 preserves 1080 m mountain elevation and GhostRider rejects legacy unprefixed data', () => {
  const rec = new GhostRecorder();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  rec.update(0, { s: 100, d: 1.5, y: 1080, worldQuat: q, branch: 'main', renderPos: pos });
  rec.update(0.1, { s: 104, d: 1.5, y: 1075, worldQuat: q, branch: 'main', renderPos: pos });
  const encoded = rec.encode();
  assert.ok(encoded.startsWith('v2:'), 'encoded ghost must carry v2 prefix');

  const fakePath = {
    isCircuit: false,
    totalLength: 2000,
    toWorld: (_s: number, _d: number, y: number) => new THREE.Vector3(0, y, 0),
  } as unknown as ConstructorParameters<typeof GhostRider>[0];
  const vehicle = { root: new THREE.Object3D() };
  const ghost = new GhostRider(fakePath, vehicle);

  ghost.load('AAAA'); // Legacy v1 string without prefix
  assert.equal(ghost.hasRecording, false);

  ghost.load(encoded);
  assert.equal(ghost.hasRecording, true);
  ghost.update(0.0, { s: 100, d: 1.5, y: 1080, worldQuat: q, branch: 'main', renderPos: new THREE.Vector3(10, 1080, 0) });
  assert.ok(Math.abs(ghost.mapPos.y - 1080) < 0.1, `expected ~1080 m elevation, got ${ghost.mapPos.y}`);
  ghost.dispose();
});

test('Goals tally counts stunts, barricades, thermals, dynamite, and big moments', () => {
  const t = createTally();
  tallyCallout(t, { label: 'DEATH LOOP!', kind: 'bonus', points: 500, id: 1, age: 0 });
  tallyCallout(t, { label: 'BARRICADE BREACHED', kind: 'bonus', points: 350, id: 2, age: 0 });
  tallyCallout(t, { label: 'THERMAL BOOST', kind: 'bonus', points: 250, id: 3, age: 0 });
  tallyCallout(t, { label: 'MID-AIR DYNAMITE', kind: 'bonus', points: 500, id: 4, age: 0 });
  tallyCallout(t, { label: 'OUTRAN THE ROCKSLIDE', kind: 'bonus', points: 500, id: 5, age: 0 });
  assert.equal(t.stuntsCleared, 1);
  assert.equal(t.barricadesBreached, 1);
  assert.equal(t.thermalBoosts, 1);
  assert.equal(t.dynamiteShots, 1);
  assert.equal(t.bigMomentsSurvived, 1);
});

test('ControlBindings default profile contains 4 distinct player configs', () => {
  const profile = createDefaultControlProfile();
  assert.equal(profile.players.length, 4);
  for (const p of profile.players) {
    assert.ok(p.keys.throttle.length > 0);
    assert.ok(p.keys.jump.length > 0);
  }
});

test('planRun keeps identical section & hazard topology between Strict and Forgiving gaps', () => {
  const theme = createCanyonTheme('KAIBAB-402');
  const makeInput = (forgivingGaps: boolean) => ({
    rng: new SeededRandom('KAIBAB-402-layout'),
    theme,
    totalLength: 2400,
    bridges: [],
    forkZone: { sWidenStart: 600, sSplitDecision: 640, sMergeEnd: 940 },
    wallSideAt: () => -1 as const,
    climbs: false,
    forgivingGaps,
  });
  const strict = planRun(makeInput(false));
  const forgiving = planRun(makeInput(true));
  assert.equal(strict.sections.length, forgiving.sections.length);
  assert.equal(strict.hazards.length, forgiving.hazards.length);
  assert.equal(strict.linearJumps.length, forgiving.linearJumps.length);
});
