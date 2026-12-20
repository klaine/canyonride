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
import { saveRun } from '../src/core/RunRecords';
import { compareSplitStanding, type SplitStanding } from '../src/core/SplitStandings';
import { FastModeFallback, FAST_MODE_SETTLE_MS } from '../src/core/FastModeFallback';

test('BigMoments clears shove and flooded on a rider it stops following', () => {
  const noop = () => {};
  const moments = new BigMoments({
    path: {
      isCircuit: false,
      isGlider: false,
      seed: 'STUB',
      totalLength: 0,
      jumpCrossings: [],
      drops: [],
      bridges: [],
      stunts: [],
      layout: {
        sections: [], stunts: [], boostPads: [], trestles: [], halls: [], camps: [],
        linearJumps: [], drops: [], vents: [], barricades: [], collapsingBridge: null,
      },
    },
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
  // A photo finish two physics steps apart goes to the first across the line, not the higher score
  assert.deepEqual(order([rider({ finishTime: 68.9 + 2 / 120, score: 9000 }), rider({ finishTime: 68.9, score: 10 })], false, false), [1, 0]);
  // Only a crossing in the same step is a dead heat that trick score settles
  assert.deepEqual(order([rider({ finishTime: 68.9, score: 10 }), rider({ finishTime: 68.9 + 1e-9, score: 9000 })], false, false), [1, 0]);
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

test('Adaptive fast mode waits out passing stalls and lets dynamic resolution try first', () => {
  // Feeds frames of `ms` each for `forMs`; returns the time at which the fallback engaged, or -1
  const run = (fb: FastModeFallback, t0: number, ms: number, forMs: number, room = false, quickEvery = 0): number => {
    let t = t0;
    for (let i = 1; t < t0 + forMs; i++) {
      const frame = quickEvery && i % quickEvery === 0 ? 16 : ms;
      t += frame;
      if (fb.sample(t, frame, true, room)) return t;
    }
    return -1;
  };
  // A 1.5 s stall (the old 12-frame trigger fired here) is not enough
  assert.equal(run(new FastModeFallback(), 0, 125, 1500), -1);
  // Sustained 8 fps engages after ~2.5 s, a stray quick frame does not start the count over
  const at = run(new FastModeFallback(), 0, 125, 10000, false, 7);
  assert.ok(at > 2400 && at < 3400, `engaged at ${at}`);
  // While dynamic resolution can still step down it gets its chance first
  assert.ok(run(new FastModeFallback(), 0, 125, 10000, true) > 5900);
  // Steady quick frames reset the stretch; hitches over 1.5 s neither count nor reset
  const fb = new FastModeFallback();
  assert.equal(run(fb, 0, 125, 2000), -1);
  assert.equal(run(fb, 2000, 16, 100), -1);
  assert.equal(run(fb, 2100, 125, 2000), -1);
  assert.equal(fb.sample(6000, 5000, true, false), false);
  // Nothing counts inside the settle window after a change to the rendering cost
  const settled = new FastModeFallback();
  settled.settle(0);
  const late = run(settled, 0, 125, 10000);
  assert.ok(late > FAST_MODE_SETTLE_MS + 2200, `engaged at ${late}`);
  // Loading or a hidden tab breaks the stretch
  const gated = new FastModeFallback();
  assert.equal(run(gated, 0, 125, 2000), -1);
  assert.equal(gated.sample(2100, 125, false, false), false);
  assert.equal(run(gated, 2100, 125, 2000), -1);
});

test('glider ring arrow: hidden when the ring is in view and near, edge-clamped when off screen or behind', async () => {
  const { ringArrow } = await import('../src/ui/RingBearing');
  const out = { show: false, fx: 0.5, fy: 0.5, angle: 0, dist: 0 };
  assert.equal(ringArrow(0.1, 0.1, 0.9, 120, out).show, false);
  assert.equal(ringArrow(0.1, 0.1, 0.9, 400, out).show, true, 'far rings get a marker');
  ringArrow(2, 0, 0.9, 120, out);
  assert.ok(out.show && out.fx > 0.9 && out.fx <= 0.96 && Math.abs(out.fy - 0.5) < 0.01);
  assert.ok(Math.abs(out.angle - 90) < 1);
  ringArrow(0.3, 0.1, 1.2, 80, out); // behind: mirrored, so the arrow points the other way
  assert.ok(out.show && out.fx < 0.5 && out.angle < -90);
  ringArrow(0, 0, 1.5, 80, out); // dead behind: point down
  assert.ok(out.show && out.fy > 0.5);
});

function useStorage(on = true): void {
  const m = new Map<string, string>();
  const w = globalThis as unknown as { window?: unknown };
  if (on) w.window = { localStorage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } };
  else delete w.window;
}

test('a 3-lap race with a better total but a slower best lap keeps the stored best lap', () => {
  useStorage();
  try {
    saveRun('c', { time: 200, bestLap: 60, score: 0, medal: 'bronze' }, 1);
    const r = saveRun('c', { time: 180, bestLap: 62, score: 0, medal: 'bronze' }, 2);
    assert.equal(r.newBestTime, true);
    assert.equal(r.newBestLap, false);
    assert.equal(r.record.bestLap, 60);
    // Hot Lap sessions have no finish time but can still set a lap record
    const hot = saveRun('h', { time: null, bestLap: 55, score: 10, medal: 'none' }, 3);
    assert.equal(hot.newBestLap, true);
    assert.equal(hot.newBestTime, false);
  } finally { useStorage(false); }
});

