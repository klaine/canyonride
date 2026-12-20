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
