import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import type { PlayerInput } from '../src/core/InputManager';

/** A hands-off rider with Auto Throttle and touch Line Hold. */
function handsOffInput(): PlayerInput {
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
    steerLeft: false,
    steerRight: false,
    steerAxis: 0,
    steerHold: true,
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

test('A landed flip touches down in line with the slope, not a turn out of it', () => {
  const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', {});
  const bike = new BikePhysics(path, new TrickSystem());
  bike.assist = true;
  bike.autoThrottle = true;
  bike.resetToStart();
  const input = handsOffInput();
  let flips = 0;
  for (let i = 0; i < 90 * 120 && flips < 2; i++) {
    const ev = bike.step(1 / 120, input, false, i / 120);
    if (ev.landed && /FLIP/.test(ev.landed.summaryLabel) && bike.grounded) {
      flips++;
      const slope = Math.atan(path.getSurfaceInfo(bike.s, bike.d, undefined, bike.branch).slopeTan);
      assert.ok(
        Math.abs(bike.pitch - slope) < 0.6,
        `pitch ${bike.pitch.toFixed(2)} vs slope ${slope.toFixed(2)} after "${ev.landed.summaryLabel}"`
      );
    }
    if (ev.finished || bike.hp <= 0) break;
  }
  assert.ok(flips > 0, 'the hands-off ride should land at least one auto flip');
});
