import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme, type Route } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { NUGGET_HOVER, NuggetCollector, placeNuggets } from '../src/world/Pickups';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import type { PlayerInput } from '../src/core/InputManager';

const CASES: [string, Route][] = [
  ['KAIBAB-402', 'descent'],
  ['BRYCE-77', 'descent'],
  ['MARBLE-1309', 'climb'],
  ['KAIBAB-402', 'circuit'],
  ['PAINTED-58', 'circuit'],
];

const build = (seed: string, route: Route) => new CanyonPath(seed, createCanyonTheme(seed), route, {});

test('Nugget placement is a pure function of the seed and leaves the layout stream alone', () => {
  for (const [seed, route] of CASES) {
    const a = build(seed, route);
    const b = build(seed, route);
    const spotsA = placeNuggets(a);
    assert.deepEqual(spotsA, placeNuggets(b), `${seed} ${route}`);
    // Placing nuggets must not draw from the path's own generator
    assert.equal(a.rng.next(), b.rng.next(), `${seed} ${route} path.rng advanced`);
  }
});

test('Nuggets sit on rideable trail at a steady count per km', () => {
  for (const [seed, route] of CASES) {
    const path = build(seed, route);
    const spots = placeNuggets(path);
    const perKm = spots.length / (path.totalLength / 1000);
    assert.ok(perKm >= 10 && perKm <= 40, `${seed} ${route}: ${perKm.toFixed(1)} nuggets/km`);
    for (const n of spots) {
      if (n.kind === 'jump') {
        assert.ok(n.y > path.samplePath(n.s, n.branch).ledgeY - 30, `${seed} jump nugget far below the gap`);
        continue;
      }
      const surf = path.getSurfaceInfo(n.s, n.d, n.y, n.branch);
      assert.ok(Math.abs(n.d) < surf.halfWidth - 0.5, `${seed} ${route} s=${n.s.toFixed(0)} d=${n.d.toFixed(2)} off the trail`);
      assert.ok(!surf.isPit && !surf.onBridgeStyle, `${seed} ${route} s=${n.s.toFixed(0)} over a pit or bridge`);
      assert.ok(Math.abs(n.y - NUGGET_HOVER - surf.groundY) < 0.3, `${seed} ${route} s=${n.s.toFixed(0)} not hovering over the ground`);
      assert.equal(path.stuntAt(n.s, n.branch), null);
      assert.equal(path.roofAt(n.s, n.branch), null);
    }
  }
});

test('Assisted riding down the safe line picks nuggets up, each once per player', () => {
  const path = build('KAIBAB-402', 'descent');
  const spots = placeNuggets(path);
  const collector = new NuggetCollector(spots, path);
  const bike = new BikePhysics(path, new TrickSystem());
  bike.assist = true;
  bike.autoThrottle = true;
  bike.resetToStart();
  const input = {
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
  } as PlayerInput;
  let passed = 0;
  for (let i = 0; i < 40 * 120; i++) {
    bike.step(1 / 120, input, false, i / 120);
    if (i % 4 === 0) collector.collect(0, bike);
  }
  for (const n of spots) if (n.kind !== 'jump' && n.branch === 'main' && n.s < bike.s - 5) passed++;
  assert.ok(passed >= 6, `expected to ride past nuggets, passed ${passed}`);
  assert.ok(collector.collected[0] >= passed * 0.6, `collected ${collector.collected[0]} of ${passed} passed`);
  assert.equal(collector.collected[1], 0, 'player 2 keeps their own nuggets');
  const before = collector.collected[0];
  collector.collect(0, bike);
  assert.equal(collector.collected[0], before);
  collector.reset();
  assert.equal(collector.collected[0], 0);
});
