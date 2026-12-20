import test from 'node:test';
import assert from 'node:assert/strict';
import { BigMoments } from '../src/entities/BigMoments';
import type { BigMomentsInput } from '../src/entities/BigMoments';
import * as THREE from 'three';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import { CanyonPath } from '../src/world/CanyonPath';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import type { PlayerInput } from '../src/core/InputManager';
import { TiltSteering } from '../src/core/TiltSteering';
import { compareSplitStanding, type SplitStanding } from '../src/core/SplitStandings';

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

function gasInput(): PlayerInput {
  return {
    mouseNDC: new THREE.Vector2(),
    mouseScreen: { x: 0, y: 0 },
    forceThrottle: false,
    isTouchActive: false,
    throttle: true,
    brake: false,
    throttleAxis: 1,
    brakeAxis: 0,
    airFrontflip: false,
    airBackflip: false,
    airPitchAxis: 0,
    steerLeft: false,
    steerRight: false,
    steerAxis: 0,
    steerHold: false,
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

test('A parked (finished) bike renders in the same place whatever the frame alpha', () => {
  const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', {});
  const bike = new BikePhysics(path, new TrickSystem());
  bike.resetToStart();
  const input = gasInput();
  for (let i = 0; i < 240; i++) bike.step(1 / 120, input, false, i / 120);
  assert.ok(bike.speed > 5, 'bike should be moving before it is parked');
  // The split-screen wipe-out path: flagged finished mid-run while moving
  bike.finished = true;
  bike.step(1 / 120, input, false, 2);
  bike.updateRenderInterpolation(0.05);
  const a = bike.renderPos.clone();
  bike.step(1 / 120, input, false, 2.01);
  bike.updateRenderInterpolation(0.95);
  assert.ok(a.distanceTo(bike.renderPos) < 1e-6, `parked bike moved ${a.distanceTo(bike.renderPos)} m`);
});

test('Split-screen results follow the live standings and Hot Lap is decided by the best lap', () => {
  const rider = (over: Partial<SplitStanding>): SplitStanding => ({
    finishTime: null, wiped: false, lap: 1, s: 0, bestLap: null, score: 0, ...over,
  });
  const order = (list: SplitStanding[], circuit: boolean, hotLap: boolean) =>
    list.map((r, i) => ({ r, i })).sort((a, b) => compareSplitStanding(a.r, b.r, circuit, hotLap)).map((e) => e.i);
  // Finisher, then the rider nearest the line ahead of a high scorer half-way, then the wiped rider
  const race = [
    rider({ s: 900, score: 500 }),
    rider({ finishTime: 80, s: 1000, score: 100 }),
    rider({ s: 500, score: 3000 }),
    rider({ wiped: true, s: 950, score: 9000 }),
  ];
  assert.deepEqual(order(race, false, false), [1, 0, 2, 3]);
  // On a circuit a later lap beats more metres on an earlier one
  assert.deepEqual(order([rider({ lap: 2, s: 1500 }), rider({ lap: 3, s: 100 })], true, false), [1, 0]);
  // Hot Lap: fastest best lap wins, riders with no lap go last, score breaks ties
  const hot = [
    rider({ bestLap: 62, score: 100 }),
    rider({ score: 9000 }),
    rider({ bestLap: 58.5, score: 50 }),
    rider({ score: 10 }),
  ];
  assert.deepEqual(order(hot, true, true), [2, 0, 1, 3]);
});

test('TiltSteering.recenter takes the held angle as level', () => {
  const tilt = new TiltSteering();
  const inner = tilt as unknown as { listening: boolean; lastEventMs: number; rawRoll: number };
  inner.listening = true;
  inner.lastEventMs = performance.now();
  inner.rawRoll = (20 * Math.PI) / 180;
  for (let i = 0; i < 60; i++) tilt.update(1 / 60, 1);
  assert.ok(tilt.axis > 0.5, 'a tilted phone steers before it is levelled');
  tilt.recenter();
  tilt.update(1 / 60, 1);
  assert.equal(tilt.axis, 0);
  inner.rawRoll = (-20 * Math.PI) / 180;
  for (let i = 0; i < 60; i++) tilt.update(1 / 60, 1);
  assert.ok(tilt.axis < -0.5, 'leaning past the new level steers the other way');
});

test('A DEV ?startS= drop-in near the end of a circuit still counts the lap at the line', () => {
  const opts = { archetype: 'figure_eight' as const };
  const path = new CanyonPath('CIRC-2', createCanyonTheme('CIRC-2', opts), 'circuit', opts);
  const bike = new BikePhysics(path, new TrickSystem());
  bike.autoThrottle = true;
  bike.assist = true;
  bike.resetToStart();
  bike.teleportTo(path.totalLength * 0.95);
  bike.lap = path.totalLaps;
  const input = gasInput();
  let finished = false;
  let wrapped = false;
  // Stop once past the line the first time round, before a whole lap could fill the sectors by riding
  for (let i = 0; i < 30 * 120 && !finished; i++) {
    finished = Boolean(bike.step(1 / 120, input, false, i / 120).finished);
    if (bike.s < path.totalLength * 0.5) wrapped = true;
    if (wrapped && bike.s > 120) break;
  }
  assert.ok(finished, `final lap never counted (s=${bike.s.toFixed(1)} of ${path.totalLength.toFixed(0)})`);
  assert.equal(bike.lapTimes.length, 1);
});
