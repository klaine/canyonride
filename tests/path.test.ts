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

test('A trailing rider who falls through a fallen deck carries on beyond it instead of riding back into the hole', () => {
  // DECK-1's climb bridge is long enough that a fall near its start would back the run-up restart off the deck
  const path = new CanyonPath('DECK-1', createCanyonTheme('DECK-1'), 'climb', {});
  const br = path.layout.collapsingBridge!;
  path.brokenDeckIds.add(br.id);
  const tricks = new TrickSystem();
  let falls = 0;
  tricks.setCalloutListener((c) => {
    if (c.kind === 'crash') falls++;
  });
  const bike = new BikePhysics(path, tricks);
  bike.assist = true;
  bike.autoThrottle = true;
  bike.resetToStart(0, br.sStart - 60);
  const input = idleInput();
  let past = false;
  for (let i = 0; i < 120 * 30 && !past; i++) {
    bike.step(1 / 120, input, false, i / 120);
    past = !bike.isRespawning && bike.s > br.sEnd + 5;
  }
  assert.ok(past, `stuck at s=${bike.s.toFixed(1)} after ${falls} falls (deck ${br.sStart.toFixed(0)}-${br.sEnd.toFixed(0)})`);
  assert.equal(falls, 1);
});

const JUMP_SEEDS = Array.from({ length: 16 }, (_, i) => `JUMP-${i * 7 + 3}`);

test('Linear gap jumps state the speed they really take and are fed a boost pad that reaches it', () => {
  let jumps = 0;
  for (const seed of JUMP_SEEDS) {
    for (const route of ['descent', 'climb'] as const) {
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
      for (const jc of path.jumpCrossings) {
        jumps++;
        const need = path.jumpClearSpeedOf(jc);
        const where = `${seed} ${route} ${jc.kind} at s=${jc.sTakeoff}`;
        assert.ok(need <= 36.15, `${where} needs ${need.toFixed(1)} m/s, beyond top speed`);
        assert.ok(jc.minClearSpeed >= need, `${where} states ${jc.minClearSpeed} but needs ${need.toFixed(1)}`);
        const pad = path.boostPads.find(
          (bp) => bp.branch === jc.branch && bp.sEnd <= jc.sTakeoff && bp.sEnd >= jc.sTakeoff - jc.kickerLength - 10
        );
        assert.ok(pad, `${where} has no boost pad in its run-up`);
        assert.ok(pad.targetSpeed >= jc.minClearSpeed, `${where} pad ${pad.targetSpeed} < ${jc.minClearSpeed}`);
        const lip = path.getSurfaceInfo(jc.sTakeoff, 0, undefined, jc.branch);
        assert.ok(Math.abs(lip.groundY - (jc.yTakeoff + jc.kickerHeight)) < 0.5, `${where} lip at ${lip.groundY.toFixed(2)}`);
        const land = path.getSurfaceInfo(jc.sLand + 1, 0, undefined, jc.branch);
        assert.ok(!land.isGapAir && Math.abs(land.groundY - jc.yLand) < 1.5, `${where} deck at ${land.groundY.toFixed(2)} vs ${jc.yLand.toFixed(2)}`);
      }
    }
  }
  assert.ok(jumps > 10, `only ${jumps} jumps sampled`);
});

const CIRCUITS = ['stacked_gorge', 'figure_eight', 'mesa_ring', 'corkscrew_mine', 'stunt_bowl'] as const;

test('Circuit jumps are reachable below top speed and their decks match the surface physics reads', () => {
  let jumps = 0;
  for (const archetype of CIRCUITS) {
    for (const seed of ['LOOP-3', 'LOOP-41']) {
      const opts = { archetype, forgivingGaps: false } as const;
      const path = new CanyonPath(seed, createCanyonTheme(seed, opts), 'circuit', opts);
      for (const jc of path.jumpCrossings) {
        jumps++;
        const where = `${seed} ${archetype} ${jc.kind} at s=${jc.sTakeoff.toFixed(0)}`;
        const need = path.jumpClearSpeedOf(jc);
        assert.ok(need <= 36.15, `${where} needs ${need.toFixed(1)} m/s`);
        const lip = path.getSurfaceInfo(jc.sTakeoff, 0, undefined, jc.branch);
        assert.ok(Math.abs(lip.groundY - (jc.yTakeoff + jc.kickerHeight)) < 0.5, `${where} lip at ${lip.groundY.toFixed(2)}`);
        assert.equal(path.getSurfaceInfo(path.advanceS(jc.sTakeoff, 3), 0, undefined, jc.branch).isGapAir, true, `${where} gap`);
        const land = path.getSurfaceInfo(path.advanceS(jc.sLand, 1), 0, undefined, jc.branch);
        assert.ok(!land.isGapAir && Math.abs(land.groundY - jc.yLand) < 1.5, `${where} deck at ${land.groundY.toFixed(2)} vs ${jc.yLand.toFixed(2)}`);
      }
    }
  }
  assert.ok(jumps >= 5, `only ${jumps} circuit jumps sampled`);
});

test('Circuit track coordinates wrap cleanly across the start line', () => {
  for (const archetype of CIRCUITS) {
    const opts = { archetype } as const;
    const path = new CanyonPath('WRAP-8', createCanyonTheme('WRAP-8', opts), 'circuit', opts);
    const L = path.totalLength;
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-6, `${archetype} ${what}: ${a} vs ${b}`);
    near(path.wrapS(-3), L - 3, 'wrapS(-3)');
    near(path.wrapS(L + 3), 3, 'wrapS(L+3)');
    near(path.advanceS(L - 1, 3), 2, 'advanceS(L-1, 3)');
    near(path.wrapDelta(1, L - 1), 2, 'wrapDelta(1, L-1)');
    near(path.wrapDelta(L - 1, 1), -2, 'wrapDelta(L-1, 1)');
    const before = path.samplePath(L - 0.5, 'main').trailPos;
    const after = path.samplePath(0.5, 'main').trailPos;
    assert.ok(before.distanceTo(after) < 3, `${archetype} trail jumps ${before.distanceTo(after).toFixed(2)} m at the seam`);
  }
});

test('Circuit jumps change size from seed to seed, stay clearable at their stated speed and are fed boost rails', () => {
  for (const archetype of CIRCUITS) {
    const gaps = new Set<number>();
    for (let i = 0; i < 10; i++) {
      const seed = `VARY-${i * 13 + 1}`;
      const strict = new CanyonPath(seed, createCanyonTheme(seed, { archetype }), 'circuit', { archetype, forgivingGaps: false });
      const easy = new CanyonPath(seed, createCanyonTheme(seed, { archetype }), 'circuit', { archetype, forgivingGaps: true });
      assert.deepEqual(
        easy.jumpCrossings.map((jc) => [jc.sTakeoff, jc.sLand, jc.kickerHeight]),
        strict.jumpCrossings.map((jc) => [jc.sTakeoff, jc.sLand, jc.kickerHeight]),
        `${seed} ${archetype}: Strict and Forgiving lay out different jumps`
      );
      const path = strict;
      const L = path.totalLength;
      for (let s = 0; s < L; s += 5) {
        const p = path.samplePath(s, 'main').trailPos;
        assert.ok(Number.isFinite(p.x + p.y + p.z), `${seed} ${archetype} NaN at s=${s}`);
      }
      const collapse = path.layout.collapsingBridge;
      for (const bp of path.boostPads) {
        const where = `${seed} ${archetype} pad ${bp.sStart}-${bp.sEnd}`;
        assert.ok(bp.sStart >= 0 && bp.sEnd < L && bp.sStart < bp.sEnd, `${where} crosses the start line`);
        assert.ok(!path.jumpCrossings.some((jc) => bp.sStart < jc.sLand && bp.sEnd > jc.sTakeoff), `${where} over a gap`);
        assert.ok(!collapse || bp.sEnd < collapse.sStart || bp.sStart > collapse.sEnd, `${where} on the Lap 3 bridge`);
        assert.ok(!path.layout.hazards.some((h) => h.s > bp.sStart - 4 && h.s < bp.sEnd + 4), `${where} runs into a hazard`);
      }
      for (const jc of path.jumpCrossings) {
        const where = `${seed} ${archetype} ${jc.kind} at s=${jc.sTakeoff}`;
        const need = path.jumpClearSpeedOf(jc);
        assert.ok(need <= jc.minClearSpeed, `${where} states ${jc.minClearSpeed} but needs ${need.toFixed(1)}`);
        const pad = path.boostPads.find((bp) => bp.sEnd <= jc.sTakeoff && bp.sEnd >= jc.sTakeoff - jc.kickerLength - 10);
        assert.ok(pad && pad.targetSpeed >= jc.minClearSpeed, `${where} has no boost rails reaching its speed`);
        if (jc.kind !== 'step_up') gaps.add(jc.sLand - jc.sTakeoff);
      }
    }
    assert.ok(gaps.size >= 3, `${archetype} big jumps are the same size on every seed: ${[...gaps].join(', ')}`);
  }
});
