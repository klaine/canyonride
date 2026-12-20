import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath, createPathSample, createSurfaceQuery } from '../src/world/CanyonPath';
import { BikePhysics } from '../src/entities/BikePhysics';
import { TyreGrip } from '../src/entities/TyreGrip';
import { TrickSystem } from '../src/entities/TrickSystem';
import { createStuntFrame, evalStuntFrame } from '../src/world/StuntTrack';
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
  const path = new CanyonPath('ZION-9', createCanyonTheme('ZION-9', opts), 'circuit', opts);
  const rocks = path.layout.hazards.filter((h) => (h.minLap ?? 1) >= 2);
  assert.ok(rocks.length > 0, 'ZION-9 figure_eight should have Lap 2 rockfall');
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
      // Inside the 24 m pillar spacing, so the crash is into this hazard and not the one before it
      bike.teleportTo(h.s - 20, 'main', h.d);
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

test('A reused stunt frame matches a freshly built one at every point of every loop and corkscrew', () => {
  const frame = createStuntFrame();
  let checked = 0;
  {
    // This seed's descent carries a death loop and three corkscrews
    const path = new CanyonPath('BRYCE-7', createCanyonTheme('BRYCE-7'), 'descent', {});
    for (const st of path.stunts) {
      for (let i = 0; i <= 50; i++) {
        const d = ((i % 5) - 2) * 0.8;
        assert.deepEqual(evalStuntFrame(st, i / 50, d, frame), evalStuntFrame(st, i / 50, d), `${st.kind} u=${i / 50}`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 4 * 51, `only ${checked} frames checked`);
});

/**
 * Rides `sFrom`..`sTo` hands-off and returns the worst |horizontal world speed / speed - 1| over 0.1 s grounded
 * windows there (only windows on a bridge deck when `deckOnly`), and the mean gap (rad) between the slope physics
 * reports under the bike (what its pitch and grounded vy follow) and the gradient it really climbs in those windows.
 */
function worstWorldSpeedError(
  path: CanyonPath,
  sFrom: number,
  sTo: number,
  branch: 'main' | 'alt',
  deckOnly = true
): { speed: number; slope: number } {
  const bike = new BikePhysics(path, new TrickSystem());
  bike.assist = true;
  bike.autoThrottle = true;
  bike.resetToStart();
  bike.teleportTo(path.advanceS(sFrom, -20), branch, 0);
  bike.speed = 20;
  const input = handsOffInput();
  let worst = 0;
  let slopeErr = 0;
  let windows = 0;
  let px = bike.worldPos.x;
  let py = bike.y;
  let pz = bike.worldPos.z;
  let travelled = 0;
  let slopeSum = 0;
  let windowOk = true;
  for (let i = 0; i < 120 * 20; i++) {
    bike.step(1 / 120, input, false, i / 120);
    if (bike.isRespawning) break;
    travelled += bike.speed / 120;
    slopeSum += Math.atan(path.getSurfaceInfo(bike.s, bike.d, bike.y, branch).slopeTan);
    const ps = path.samplePath(bike.s, branch);
    const inside = path.wrapDelta(bike.s, sFrom) >= 0 && path.wrapDelta(bike.s, sTo) <= 0;
    if (!bike.grounded || bike.branch !== branch || !inside || (deckOnly && !ps.onBridge)) windowOk = false;
    if (i % 12 === 11) {
      const moved = Math.hypot(bike.worldPos.x - px, bike.worldPos.z - pz);
      if (windowOk && travelled > 1) {
        worst = Math.max(worst, Math.abs(moved / travelled - 1));
        slopeErr += Math.abs(slopeSum / 12 - Math.atan((bike.y - py) / moved));
        windows++;
      }
      px = bike.worldPos.x;
      py = bike.y;
      pz = bike.worldPos.z;
      travelled = 0;
      slopeSum = 0;
      windowOk = true;
      if (path.wrapDelta(bike.s, sTo) > 0) break;
    }
  }
  return { speed: worst, slope: slopeErr / Math.max(1, windows) };
}

test('Bikes cross bridges at their speedometer speed: s is not metres there, the path says how far it runs', () => {
  let spans = 0;
  const check = (where: string, err: { speed: number; slope: number }, speedTol = 0.05) => {
    assert.ok(err.speed < speedTol, `${where}: world speed off by ${(err.speed * 100).toFixed(1)}%`);
    // The deck's real gradient, not one steepened by the s span being shorter than the deck
    assert.ok(err.slope < 0.02, `${where}: slope ${err.slope.toFixed(3)} rad off the deck on average`);
    spans++;
  };
  for (const seed of ['KAIBAB-402', 'BRYCE-33', 'ALPHA-5', 'ZION-9']) {
    for (const route of ['descent', 'climb'] as const) {
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
      for (const br of path.bridges) {
        if (path.collapsedBridgeIds.has(br.id)) continue;
        const branch = br.branch ?? 'main';
        check(`${seed} ${route} ${br.style} ${branch} bridge at ${br.sStart.toFixed(0)}`, worstWorldSpeedError(path, br.sStart, br.sEnd, branch));
      }
    }
  }
  assert.ok(spans >= 12, `only ${spans} bridge spans ridden`);
  // The stunt bowl's Sky Terrace alt line is laid out on main's s but runs ~1.8x as far
  for (const seed of ['ALPHA-5', 'LOOP-41']) {
    const opts = { archetype: 'stunt_bowl' } as const;
    const path = new CanyonPath(seed, createCanyonTheme(seed, opts), 'circuit', opts);
    for (const br of path.bridges) {
      if (br.branch === 'alt') check(`${seed} stunt bowl alt ${br.style} at ${br.sStart}`, worstWorldSpeedError(path, br.sStart, br.sEnd, 'alt'));
    }
    // ...and the whole line, through the kinks where its arches meet the terrace
    for (const fz of path.forkZones) {
      check(`${seed} stunt bowl alt line`, worstWorldSpeedError(path, fz.sSplitDecision + 4, fz.sMergeEnd - 4, 'alt', false));
    }
  }
  // The mesa ring's bore cuts a chord through the mesa: shorter than main's s span, at the Hermite's uneven pace
  for (const seed of ['ALPHA-5', 'LOOP-41']) {
    const opts = { archetype: 'mesa_ring' } as const;
    const path = new CanyonPath(seed, createCanyonTheme(seed, opts), 'circuit', opts);
    for (const fz of path.forkZones) {
      // The whole alt line; the portals change pace within a metre or two, hence the wider margin
      const err = worstWorldSpeedError(path, fz.sSplitDecision + 4, fz.sMergeEnd - 4, 'alt', false);
      check(`${seed} mesa ring alt line ${fz.sSplitDecision}-${fz.sMergeEnd}`, err, 0.08);
    }
    assert.ok(path.forkZones.length > 0, `${seed} mesa ring should have its tunnel alt`);
  }
});

test('Broken bridge gaps are about 20 m of real deck, clear at normal speed and wipe out when taken too slow', () => {
  let checked = 0;
  for (const [seed, route] of [['ZION-9', 'descent'], ['OWL-8', 'climb'], ['DUST-12', 'climb']] as const) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), route, { forgivingGaps: false });
    for (const br of path.bridges) {
      if (!path.collapsedBridgeIds.has(br.id)) continue;
      const gap = path.getCollapsedBridgeGap(br);
      const branch = br.branch ?? 'main';
      const a = path.samplePath(gap.sGapStart, branch).trailPos;
      const b = path.samplePath(gap.sGapEnd, branch).trailPos;
      const width = Math.hypot(b.x - a.x, b.z - a.z);
      assert.ok(width > 12 && width < 21, `${seed} ${route}: gap is ${width.toFixed(1)} m across`);
      for (const v0 of [20, 22, 26]) {
        const ride = rideGap(path, gap.sRampStart - 30, gap.sGapEnd, branch, v0);
        assert.ok(ride.landed && !ride.wipedOut, `${seed} ${route} broken bridge at ${v0} m/s: ${ride.labels.join('|')}`);
      }
      const slow = rideGap(path, gap.sRampStart - 30, gap.sGapEnd, branch, 12);
      assert.ok(slow.wipedOut, `${seed} ${route} broken bridge at 12 m/s should come up short: ${slow.labels.join('|')}`);
      checked++;
    }
  }
  // A bridge that collapses during the run opens the same gap
  const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', { forgivingGaps: false });
  const br = path.bridges.find((b) => (b.branch ?? 'main') === 'main' && !path.collapsedBridgeIds.has(b.id));
  assert.ok(br, 'KAIBAB-402 should have a standing main bridge');
  path.collapsedBridgeIds.add(br.id);
  const gap = path.getCollapsedBridgeGap(br);
  for (const v0 of [20, 22, 26]) {
    const ride = rideGap(path, gap.sRampStart - 30, gap.sGapEnd, 'main', v0);
    assert.ok(ride.landed && !ride.wipedOut, `collapsed KAIBAB-402 bridge at ${v0} m/s: ${ride.labels.join('|')}`);
  }
  assert.ok(rideGap(path, gap.sRampStart - 30, gap.sGapEnd, 'main', 12).wipedOut, 'collapsed KAIBAB-402 bridge at 12 m/s');
  assert.ok(checked > 0, 'the seeds should have broken bridges');
});

test('Assisted hands-off riders finish linear runs and lap every circuit without a wipe-out loop', () => {
  const ride = (path: CanyonPath, laps: number, maxSeconds: number) => {
    const bike = new BikePhysics(path, new TrickSystem());
    bike.assist = true;
    bike.autoThrottle = true;
    bike.resetToStart();
    const input = handsOffInput();
    let wipeOuts = 0;
    let wasRespawning = false;
    let lapsDone = 0;
    for (let i = 0; i < maxSeconds * 120; i++) {
      const ev = bike.step(1 / 120, input, false, i / 120);
      if (bike.isRespawning && !wasRespawning) wipeOuts++;
      wasRespawning = bike.isRespawning;
      if (ev.completedLap) lapsDone++;
      if (bike.finished || lapsDone >= laps || bike.hp <= 0) break;
    }
    return { done: bike.finished || lapsDone >= laps, wipeOuts, at: bike.s.toFixed(0) };
  };
  for (const seed of ['KAIBAB-402', 'RIM-77', 'ZION-9', 'ALPHA-5', 'OWL-8', 'DUST-12']) {
    for (const route of ['descent', 'climb'] as const) {
      // Strict gaps: every jump and broken bridge has to be cleared, none bypassed
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, { forgivingGaps: false });
      const r = ride(path, 1, 600);
      assert.ok(r.done && r.wipeOuts <= 1, `${seed} ${route}: finished ${r.done}, ${r.wipeOuts} wipe-outs, stopped at s=${r.at}`);
    }
  }
  for (const archetype of ['stacked_gorge', 'figure_eight', 'mesa_ring', 'corkscrew_mine', 'stunt_bowl'] as const) {
    const opts = { archetype, forgivingGaps: false } as const;
    const path = new CanyonPath('LOOP-3', createCanyonTheme('LOOP-3', opts), 'circuit', opts);
    const r = ride(path, 2, 400);
    assert.ok(r.done && r.wipeOuts <= 1, `LOOP-3 ${archetype}: lapped ${r.done}, ${r.wipeOuts} wipe-outs, stopped at s=${r.at}`);
  }
});

test('Bandit rounds hit the rider for their damage once, and spent rounds are reused instead of rebuilt', async () => {
  // EncounterManager paints its target and barrel textures on a 2D canvas: give it one that draws nothing
  const imageData = (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(4, w * h * 4)) });
  const context = (canvas: object): unknown =>
    new Proxy({} as Record<string | symbol, unknown>, {
      get: (store, key) => {
        if (key === 'canvas') return canvas;
        if (key === 'getImageData') return (_x: number, _y: number, w: number, h: number) => imageData(w, h);
        if (key === 'createImageData') return (w: number, h: number) => imageData(w, h);
        if (key === 'measureText') return () => ({ width: 10 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') {
          return () => ({ addColorStop: () => undefined });
        }
        return key in store ? store[key] : () => undefined;
      },
      set: (store, key, value) => {
        store[key] = value;
        return true;
      },
    });
  const makeCanvas = () => {
    const canvas: Record<string, unknown> = { width: 1, height: 1, style: {}, addEventListener: () => undefined };
    let ctx: unknown;
    canvas.getContext = () => (ctx ??= context(canvas));
    return canvas;
  };
  const g = globalThis as unknown as { document?: unknown };
  const hadDocument = 'document' in g;
  g.document ??= { createElement: makeCanvas, createElementNS: makeCanvas };
  try {
    const { EncounterManager } = await import('../src/entities/EncounterManager');
    const uniforms = new Proxy({} as Record<string | symbol, { value: unknown }>, {
      get: (store, key) => (store[key] ??= { value: 0 }),
    });
    const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', {});
    const enc = new EncounterManager(path, uniforms as never, new TrickSystem(), false);
    const ps = path.samplePath(200, 'main');
    const rider = ps.trailPos.clone();
    const chest = rider.clone().setY(rider.y + 1.15);
    const muzzle = chest.clone().addScaledVector(ps.tangent2D, 30);
    const still = new THREE.Vector3();
    const fire = () => {
      for (let i = 0; i < 3; i++) enc.fireAtRider(muzzle, chest, still, 200 + 30);
    };
    const fly = (): number => {
      let damage = 0;
      for (let f = 0; f < 90; f++) damage += enc.update(1 / 60, f / 60, 200, rider, still).playerHitDamage;
      return damage;
    };
    const before = enc.group.children.length;
    fire();
    const rounds = enc.group.children.slice(before);
    assert.equal(rounds.length, 3);
    assert.equal(fly(), 3 * 14, 'first volley');
    assert.ok(rounds.every((m) => !m.visible), 'spent rounds still drawn');
    fire();
    assert.equal(enc.group.children.length, before + 3, 'the second volley built new meshes');
    assert.ok(rounds.every((m) => m.visible && m.parent === enc.group), 'spent rounds not reused');
    assert.equal(fly(), 3 * 14, 'second volley');
    enc.dispose();
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('A wipe-out anywhere on a circuit or a linear run respawns the bike on solid ground', () => {
  const input = handsOffInput();
  let checked = 0;
  for (const [seed, route] of [['KAIBAB-402', 'circuit'], ['ZION-9', 'circuit'], ['ALPHA-5', 'descent']] as const) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
    const branches = path.isCircuit ? (['main', 'alt'] as const) : (['main'] as const);
    for (const branch of branches) {
      for (let s0 = 40; s0 < path.totalLength - 20; s0 += 37) {
        const bike = new BikePhysics(path, new TrickSystem());
        bike.resetToStart();
        bike.teleportTo(s0, branch, 0);
        bike.wipeOut('X', 0);
        for (let i = 0; i < 400 && bike.isRespawning; i++) bike.step(1 / 120, input, false, 0);
        const surf = path.getSurfaceInfo(bike.s, bike.d, undefined, bike.branch);
        assert.ok(!surf.isGapAir, `${seed} ${route}/${branch}: crash at ${s0} respawned over open air at s=${bike.s.toFixed(1)}`);
        assert.ok(Number.isFinite(bike.y), `${seed}: non-finite respawn height`);
        checked++;
      }
    }
  }
  assert.ok(checked > 40);
});
