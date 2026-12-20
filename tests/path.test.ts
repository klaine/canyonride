import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import type { PlayerInput } from '../src/core/InputManager';

function idleInput(): PlayerInput {
  return {
    mouseNDC: new THREE.Vector2(),
    mouseScreen: { x: 0, y: 0 },
    forceThrottle: false,
    isTouchActive: false,
    throttle: false,
    brake: false,
    throttleAxis: 0,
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

function findLinearSeedWithCollapsingBridge(): CanyonPath {
  for (let i = 0; i < 60; i++) {
    const seed = `COLLAPSE-${i}`;
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    if (path.layout.collapsingBridge) return path;
  }
  throw new Error('no descent seed with a collapsing bridge in the first 60');
}

test('A linear bridge that fell during the run is open air end to end until the run is reset', () => {
  const path = findLinearSeedWithCollapsingBridge();
  const br = path.layout.collapsingBridge!;
  const mid = (br.sStart + br.sEnd) * 0.5;
  const probes = [br.sStart + 1, mid, br.sEnd - 1];
  for (const s of probes) assert.equal(path.getSurfaceInfo(s, 0, undefined, br.branch).isGapAir, false);
  path.brokenDeckIds.add(br.id);
  for (const s of probes) {
    assert.equal(path.getSurfaceInfo(s, 0, undefined, br.branch).isGapAir, true, `deck at s=${s.toFixed(1)} still solid`);
  }
  path.resetCollapsedBridges();
  for (const s of probes) assert.equal(path.getSurfaceInfo(s, 0, undefined, br.branch).isGapAir, false);
});

test('A rider who crashes just past a fallen deck respawns beyond it, not back on the missing planks', () => {
  const path = findLinearSeedWithCollapsingBridge();
  const br = path.layout.collapsingBridge!;
  path.brokenDeckIds.add(br.id);
  const bike = new BikePhysics(path, new TrickSystem());
  bike.resetToStart(0, br.sEnd + 4);
  bike.wipeOut('TEST', 0);
  const input = idleInput();
  for (let i = 0; i < 120 * 6 && bike.isRespawning; i++) bike.step(1 / 120, input, false, i / 120);
  assert.equal(bike.isRespawning, false);
  assert.ok(bike.s > br.sEnd, `respawned at s=${bike.s.toFixed(1)}, deck ends at ${br.sEnd.toFixed(1)}`);
});
