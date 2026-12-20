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
import { CanyonPath } from '../src/world/CanyonPath';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import { screenRoll } from '../src/core/TiltSteering';
import { HitDice, TARGET_DEFENCE, hitChance, resolveShot, shotModifier, type ShotCheck } from '../src/entities/HitDice';
import type { PlayerInput } from '../src/core/InputManager';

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

/** A rider with Auto Throttle on who only ever holds one steering position. */
function steadyInput(steerAxis: number, steerHold: boolean): PlayerInput {
  return {
    mouseNDC: new THREE.Vector2(),
    mouseScreen: { x: 0, y: 0 },
    forceThrottle: false,
    isTouchActive: true,
    throttle: true,
    brake: false,
    throttleAxis: 1,
    brakeAxis: 0,
    airFrontflip: false,
    airBackflip: false,
    airPitchAxis: 0,
    steerLeft: steerAxis < -0.15,
    steerRight: steerAxis > 0.15,
    steerAxis,
    steerHold,
    controlSensitivity: 1,
    shift: false,
    whipDir: 0,
    nacHeld: false,
    supermanHeld: false,
    jumpHeld: false,
    jumpJustPressed: false,
    jumpJustReleased: false,
    firingHeld: false,
    firingJustPressed: false,
    reloadJustPressed: false,
    sinceManualAim: 99,
    tickPhysicsBuffers: () => undefined,
    consumeJumpPress: () => false,
    consumeJumpRelease: () => false,
    setAssistedAim: () => undefined,
    resetCenterAim: () => undefined,
  };
}

function rideFor(seconds: number, input: PlayerInput): BikePhysics {
  const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', {});
  const bike = new BikePhysics(path, new TrickSystem());
  bike.autoThrottle = true;
  bike.resetToStart();
  for (let i = 0; i < seconds * 120; i++) bike.step(1 / 120, input, false, i / 120);
  return bike;
}

test('Touch line hold follows the trail hands-off where raw steering runs straight off it', () => {
  // 2.5 s ends on the straight before the bend at s 95-110 (the opening ~90 units of s are only ~70 m of trail, so a
  // longer ride reaches it); line hold drifts there by the same d whether or not s is true distance
  const held = rideFor(2.5, steadyInput(0, true));
  const raw = rideFor(2.5, steadyInput(0, false));
  assert.ok(Math.abs(held.d) < 2, `line hold should stay near its lane, got d=${held.d.toFixed(2)}`);
  assert.ok(Math.abs(held.headingOffset) < 0.06, `line hold should ride parallel, got ${held.headingOffset.toFixed(3)}`);
  assert.ok(Math.abs(raw.d) > 3, `raw steering with no input should have left its lane, got d=${raw.d.toFixed(2)}`);
});

test('Touch line hold turns thumb position into a heading across the trail, not a turn rate', () => {
  const right = rideFor(1, steadyInput(0.5, true));
  const left = rideFor(1, steadyInput(-0.5, true));
  // Half a throw holds a steady angle of roughly half the allowed heading; it doesn't keep winding up
  assert.ok(right.headingOffset > 0.15 && right.headingOffset < 0.3, `got ${right.headingOffset.toFixed(3)}`);
  assert.ok(left.headingOffset < -0.15 && left.headingOffset > -0.3, `got ${left.headingOffset.toFixed(3)}`);
  assert.ok(right.d > 1.5 && left.d < -1.5, '+d is the rider\'s right');
});

test('Tilt steering reads the same roll however the phone is held', () => {
  const deg = (rad: number) => (rad * 180) / Math.PI;
  // Upright portrait and flat on a table are both level
  assert.ok(Math.abs(deg(screenRoll(90, 0, 0))) < 0.01);
  assert.ok(Math.abs(deg(screenRoll(0, 0, 0))) < 0.01);
  // Portrait, right edge dipped 20 degrees: steer right
  assert.ok(Math.abs(deg(screenRoll(0, 20, 0)) - 20) < 0.01);
  assert.ok(Math.abs(deg(screenRoll(0, -20, 0)) + 20) < 0.01);
  // Landscape (phone turned anticlockwise, screen angle 90), leaning back like a tray: level
  assert.ok(Math.abs(deg(screenRoll(0, -60, 90))) < 0.01);
  // ...and with its right-hand end dipped 12 degrees: steer right, same as in portrait
  assert.ok(Math.abs(deg(screenRoll(12, -60, 90)) - 12) < 0.01);
  // The other landscape (screen angle 270) mirrors every axis and must still agree
  assert.ok(Math.abs(deg(screenRoll(0, 60, 270))) < 0.01);
  assert.ok(Math.abs(deg(screenRoll(12, 60, 270)) + 12) < 0.01);
});

const easyShot: ShotCheck = { targetKind: 'bandit_body', distance: 25, shooterSpeed: 10, airborne: false, steadyFor: 0 };

test('HitDice: a natural 1 always misses and a natural 20 always crits, whatever the odds', () => {
  const hopeless: ShotCheck = { targetKind: 'bandit_head', distance: 150, shooterSpeed: 40, airborne: true, steadyFor: 0 };
  const certain: ShotCheck = { targetKind: 'barrel', distance: 5, shooterSpeed: 0, airborne: false, steadyFor: 2 };
  assert.equal(resolveShot(1, certain), 'fumble');
  assert.equal(resolveShot(20, hopeless), 'crit');
  assert.equal(resolveShot(2, certain), 'hit');
  // The longest, fastest, mid-air head shot carries -2: it takes a 17 to reach a defence of 15
  assert.equal(shotModifier(hopeless), -2);
  assert.equal(resolveShot(16, hopeless), 'miss');
  assert.equal(resolveShot(17, hopeless), 'hit');
  assert.equal(hitChance(certain), 0.95);
  assert.equal(hitChance(hopeless), 0.2);
});

test('HitDice: range, speed and air cost a shot; a steady sight and a bigger target help it', () => {
  const base = hitChance(easyShot);
  assert.equal(shotModifier(easyShot), 5, 'a plain shot carries only the proficiency bonus');
  assert.equal(base, 0.75, 'a bandit at a canter needs a 6 or better');
  assert.ok(hitChance({ ...easyShot, distance: 90 }) < base, 'long range');
  assert.ok(hitChance({ ...easyShot, shooterSpeed: 36 }) < base, 'flat out');
  assert.ok(hitChance({ ...easyShot, airborne: true }) < base, 'mid-air');
  assert.ok(hitChance({ ...easyShot, distance: 8 }) > base, 'point blank');
  assert.ok(hitChance({ ...easyShot, steadyFor: 1 }) > base, 'steady sight');
  assert.ok(hitChance({ ...easyShot, targetKind: 'bandit_head' }) < base, 'heads are smaller than bodies');
  assert.ok(hitChance({ ...easyShot, targetKind: 'barrel' }) > base, 'a fuel drum is hard to miss');
  // Even the worst realistic shot at the smallest target keeps a real chance, and nothing is ever certain
  for (const kind of Object.keys(TARGET_DEFENCE) as ShotCheck['targetKind'][]) {
    const worst = hitChance({ targetKind: kind, distance: 155, shooterSpeed: 40.5, airborne: true, steadyFor: 0 });
    const best = hitChance({ targetKind: kind, distance: 5, shooterSpeed: 0, airborne: false, steadyFor: 5 });
    assert.ok(worst >= 0.15, `${kind} at its worst should still land now and then, got ${worst}`);
    assert.ok(best <= 0.95, `${kind} at its best can still fumble`);
  }
});

test('HitDice: a clay pigeon in flight is harder than a still board, yet still a hit most of the time', () => {
  const board: ShotCheck = { ...easyShot, targetKind: 'bullseye' };
  const clay: ShotCheck = { ...board, targetMoving: true };
  assert.ok(hitChance(clay) < hitChance(board));
  assert.ok(hitChance(clay) >= 0.6, `got ${hitChance(clay)}`);
  // At range, flat out and mid-air it still lands now and then
  assert.ok(hitChance({ ...clay, distance: 90, shooterSpeed: 36, airborne: true }) >= 0.15);
  const dice = new HitDice(() => 0.25);
  assert.equal(dice.roll(clay).defence, TARGET_DEFENCE.bullseye + 3);
  assert.equal(dice.roll(board).defence, TARGET_DEFENCE.bullseye);
});

test('HitDice: rolls every face fairly and keeps count', () => {
  // A stand-in for Math.random that walks the die's faces in order
  let turn = 0;
  const dice = new HitDice(() => ((turn++ % 20) + 0.5) / 20);
  const seen = new Set<number>();
  for (let i = 0; i < 40; i++) seen.add(dice.roll(easyShot).natural);
  assert.equal(seen.size, 20);
  assert.equal(dice.rolls, 40);
  assert.equal(dice.hits, 30, 'faces 6..20, twice round');
  assert.equal(dice.crits, 2, 'only the natural 20s without a steady sight');
  dice.reset();
  assert.equal(dice.rolls + dice.hits + dice.crits, 0);
});
