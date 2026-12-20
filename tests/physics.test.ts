import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath, createPathSample, createSurfaceQuery } from '../src/world/CanyonPath';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TyreGrip } from '../src/entities/TyreGrip';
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

type GapOutcome = { landed: boolean; wipedOut: boolean; cleared: boolean; labels: string[] };

/** Rides at a held speed from `sStart` until the bike lands past `sAfter` or wipes out. */
function rideGap(path: CanyonPath, sStart: number, sAfter: number, branch: 'main' | 'alt', v0: number): GapOutcome {
  const tricks = new TrickSystem();
  const labels: string[] = [];
  tricks.setCalloutListener((item) => labels.push(item.label));
  const bike = new BikePhysics(path, tricks);
  bike.assist = true;
  bike.autoThrottle = false;
  bike.resetToStart();
  bike.teleportTo(sStart, branch, 0);
  bike.speed = v0;
  const input = handsOffInput() as { -readonly [K in keyof PlayerInput]: PlayerInput[K] };
  input.steerHold = false;
  input.isTouchActive = false;
  const out: GapOutcome = { landed: false, wipedOut: false, cleared: false, labels };
  for (let i = 0; i < 120 * 12; i++) {
    input.throttle = bike.grounded && bike.speed < v0;
    input.throttleAxis = input.throttle ? 1 : 0;
    const ev = bike.step(1 / 120, input, false, i / 120);
    if (ev.clearedMultiJump) out.cleared = true;
    if (bike.isRespawning) {
      out.wipedOut = true;
      break;
    }
    if (ev.landed && path.wrapDelta(bike.s, sAfter) > 0) {
      out.landed = true;
      break;
    }
  }
  return out;
}

test('Gorge gaps clear at their minimum speed and wipe out, unpaid, when taken 6 m/s too slow', () => {
  let checked = 0;
  for (const seed of ['ALPHA-5', 'ZION-9']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', { forgivingGaps: false });
    for (const jc of path.jumpCrossings) {
      if (jc.hasBailout || jc.kind !== 'gorge_gap') continue;
      // Start past the run-up's boost pad, which would otherwise lift the slow ride to the pad's speed
      const sStart = path.advanceS(jc.sTakeoff, -(jc.kickerLength + 1));
      const fast = rideGap(path, sStart, jc.sTakeoff, jc.branch, jc.minClearSpeed);
      assert.ok(fast.landed && !fast.wipedOut, `${seed} ${jc.kind} at ${jc.minClearSpeed.toFixed(1)} m/s: ${fast.labels.join('|')}`);
      const slow = rideGap(path, sStart, jc.sTakeoff, jc.branch, jc.minClearSpeed - 6);
      assert.ok(slow.wipedOut && !slow.cleared, `${seed} ${jc.kind} 6 m/s short: ${slow.labels.join('|')}`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'the seeds should have strict gap jumps');
});

test('Coming up short on a broken bridge wipes out instead of lifting the bike onto the deck', () => {
  const path = new CanyonPath('DUST-12', createCanyonTheme('DUST-12'), 'climb', { forgivingGaps: false });
  let checked = 0;
  for (const br of path.bridges) {
    if (!path.collapsedBridgeIds.has(br.id)) continue;
    const gap = path.getCollapsedBridgeGap(br);
    const slow = rideGap(path, gap.sRampStart - 30, gap.sGapStart, br.branch ?? 'main', 14);
    assert.ok(slow.wipedOut, `broken bridge at 14 m/s: ${slow.labels.join('|')}`);
    checked++;
  }
  assert.ok(checked > 0, 'DUST-12 climb should have a broken bridge');
});

test('Landing impact grows with closing speed instead of saturating on ordinary jumps', () => {
  const input = handsOffInput();
  const impacts: number[] = [];
  for (const seed of ['KAIBAB-402', 'SEED-11', 'SEED-48']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    const bike = new BikePhysics(path, new TrickSystem());
    bike.assist = true;
    bike.autoThrottle = true;
    bike.resetToStart();
    for (let i = 0; i < 120 * 120; i++) {
      const ev = bike.step(1 / 120, input, false, i / 120);
      if (ev.landed) impacts.push(ev.landed.impact);
      if (ev.finished || bike.hp <= 0) break;
    }
  }
  assert.ok(impacts.length >= 8, `expected several landings, got ${impacts.length}`);
  const saturated = impacts.filter((x) => x >= 0.999).length;
  assert.ok(saturated / impacts.length < 0.4, `${saturated} of ${impacts.length} landings hit full impact`);
  assert.ok(new Set(impacts.map((x) => x.toFixed(1))).size >= 4, 'impacts should spread across the range');
});

test('Assisted riders steer round the Lap 2 rockfall instead of crashing into it', () => {
  const opts = { archetype: 'figure_eight', forgivingGaps: true } as const;
  const path = new CanyonPath('RIM-77', createCanyonTheme('RIM-77', opts), 'circuit', opts);
  const rocks = path.layout.hazards.filter((h) => (h.minLap ?? 1) >= 2);
  assert.ok(rocks.length > 0, 'RIM-77 figure_eight should have Lap 2 rockfall');
  const bike = new BikePhysics(path, new TrickSystem());
  bike.assist = true;
  bike.autoThrottle = true;
  bike.resetToStart();
  bike.teleportTo(rocks[0].s - 60, 'main', 0);
  bike.lap = 2;
  const input = handsOffInput() as { -readonly [K in keyof PlayerInput]: PlayerInput[K] };
  input.steerHold = false;
  input.isTouchActive = false;
  let crashes = 0;
  for (let i = 0; i < 120 * 30; i++) {
    const ev = bike.step(1 / 120, input, false, i / 120);
    if (ev.hitHazard?.crashed) crashes++;
    if (bike.hp <= 0 || path.wrapDelta(bike.s, rocks[rocks.length - 1].s) > 30) break;
  }
  assert.equal(crashes, 0, `crashed ${crashes} times at the rockfall`);
});

test('Auto Steering keeps to the safe line in flight and clears barricades past crests', () => {
  const input = handsOffInput() as { -readonly [K in keyof PlayerInput]: PlayerInput[K] };
  input.steerHold = false;
  input.isTouchActive = false;
  const crashes: string[] = [];
  for (const [seed, route, until] of [['DUST-12', 'climb', 260], ['BRYCE-33', 'climb', 800]] as const) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
    const bike = new BikePhysics(path, new TrickSystem());
    bike.assist = true;
    bike.autoThrottle = true;
    bike.resetToStart();
    for (let i = 0; i < 120 * 90 && bike.s < until; i++) {
      const ev = bike.step(1 / 120, input, false, i / 120);
      if (ev.hitHazard?.crashed) crashes.push(`${seed} ${route} ${ev.hitHazard.kind}@${bike.s.toFixed(0)}`);
      if (ev.finished || bike.hp <= 0) break;
    }
  }
  assert.deepEqual(crashes, []);
});

test('A respawn after hitting a hazard lines the bike up beside it, not in line with it', () => {
  const input = handsOffInput() as { -readonly [K in keyof PlayerInput]: PlayerInput[K] };
  input.steerHold = false;
  input.isTouchActive = false;
  let tried = 0;
  const again: string[] = [];
  for (const seed of ['KAIBAB-402', 'ZION-9', 'DUST-12']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'descent', {});
    for (const h of path.layout.hazards) {
      if (h.kind === 'washout' || (h.minLap ?? 1) > 1) continue;
      const bike = new BikePhysics(path, new TrickSystem());
      bike.resetToStart();
      bike.teleportTo(h.s - 25, 'main', h.d);
      bike.speed = 15;
      let crashed = false;
      let respawned = false;
      for (let i = 0; i < 120 * 12; i++) {
        input.throttle = !crashed && bike.speed < 15;
        input.throttleAxis = input.throttle ? 1 : 0;
        const ev = bike.step(1 / 120, input, false, i / 120);
        if (!crashed && ev.hitHazard?.crashed) crashed = true;
        else if (crashed && !respawned && !bike.isRespawning && ev.hitHazard === undefined && bike.grounded) respawned = true;
        if (respawned && ev.hitHazard?.crashed) {
          again.push(`${seed} ${h.kind}@${h.s.toFixed(0)}`);
          break;
        }
        if (respawned && bike.s > h.s + h.length / 2 + 5) break;
      }
      if (crashed && respawned) tried++;
    }
  }
  assert.ok(tried >= 10, `only ${tried} hazards crashed into and respawned from`);
  assert.deepEqual(again, [], `crashed again after respawning from ${again.length} of ${tried}`);
});

test('A wipe-out just past a broken bridge never respawns the bike in the open gap', () => {
  const input = handsOffInput();
  let checked = 0;
  for (const [seed, route] of [['ZION-9', 'descent'], ['ZION-9', 'climb'], ['DUST-12', 'climb']] as const) {
    for (const forgivingGaps of [false, true]) {
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, { forgivingGaps });
      for (const br of path.bridges) {
        if (!path.collapsedBridgeIds.has(br.id)) continue;
        const gap = path.getCollapsedBridgeGap(br);
        for (let s0 = gap.sRampStart - 4; s0 <= gap.sGapEnd + 14; s0 += 2) {
          const bike = new BikePhysics(path, new TrickSystem());
          bike.resetToStart();
          bike.teleportTo(s0, br.branch ?? 'main', 0);
          bike.wipeOut('X', 0);
          for (let i = 0; i < 400 && bike.isRespawning; i++) bike.step(1 / 120, input, false, 0);
          const surf = path.getSurfaceInfo(bike.s, bike.d, undefined, bike.branch);
          assert.ok(!surf.isGapAir, `${seed} ${route} ${forgivingGaps ? 'forgiving' : 'strict'}: crash at ${s0.toFixed(1)} respawned in the gap at s=${bike.s.toFixed(1)} d=${bike.d.toFixed(2)}`);
          if (!forgivingGaps && path.wrapDelta(bike.s, gap.sRampStart) < 0) {
            // Backed up to a run-up: the resume speed has to carry it over
            bike.assist = true;
            bike.autoThrottle = true;
            let wiped = false;
            for (let i = 0; i < 120 * 8 && path.wrapDelta(bike.s, gap.sGapEnd + 5) < 0; i++) {
              bike.step(1 / 120, input, false, i / 120);
              if (bike.isRespawning) wiped = true;
            }
            assert.ok(!wiped, `${seed} ${route}: the run-up after a respawn at ${s0.toFixed(1)} fell short of the gap`);
          }
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 0, 'the seeds should have broken bridges');
});

test('TyreGrip: snow costs grip (slickrock worst) and a roof shuts it out', () => {
  const dry = new TyreGrip({ rainIntensity: 0, dustIntensity: 0 });
  const snow = new TyreGrip({ rainIntensity: 0, dustIntensity: 0, snowIntensity: 1 });
  assert.ok(snow.on('dirt') < dry.on('dirt'));
  assert.ok(snow.on('slickrock') / dry.on('slickrock') < snow.on('dirt') / dry.on('dirt'));
  assert.ok(snow.drag('dirt', 20, 0) > dry.drag('dirt', 20, 0));
  assert.equal(snow.on('dirt', 0, 1), dry.on('dirt'));
  const rain = new TyreGrip({ rainIntensity: 1, dustIntensity: 0 });
  assert.equal(rain.on('slickrock', 0, 1), dry.on('slickrock'));
});

test('Reused path samples and surface queries match the allocating lookups field for field', () => {
  const sample = createPathSample();
  const query = createSurfaceQuery();
  // Stored samples leave unused circuit fields out, a reused one holds them as undefined: the same to readers.
  const defined = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  for (const [route, opts] of [['descent', {}], ['circuit', { archetype: 'stunt_bowl' }]] as const) {
    const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), route, opts);
    for (let i = 0; i < 400; i++) {
      // Whole metres hit stored samples, the rest interpolate: alternate so the reused object sees both.
      const s = i % 2 === 0 ? i * 3 : i * 3.37 + 0.41;
      const d = ((i % 9) - 4) * 1.3;
      for (const branch of ['main', 'alt'] as const) {
        assert.deepEqual(
          defined(path.samplePathInto(s, branch, sample)),
          defined(path.samplePath(s, branch)),
          `sample s=${s} ${branch}`
        );
        assert.deepEqual(
          defined(path.getSurfaceInfoInto(s, d, undefined, branch, query)),
          defined(path.getSurfaceInfo(s, d, undefined, branch)),
          `surface s=${s} d=${d} ${branch}`
        );
      }
    }
  }
});
