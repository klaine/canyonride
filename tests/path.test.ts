import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { TrackClearanceIndex } from '../src/world/TrackClearance';
import { evalStuntFrame } from '../src/world/StuntTrack';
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

const STUNT_SEEDS = ['LOOP-3', 'ALPHA-1', 'RIM-77', 'ZION-9', 'OWL-8', 'DUST-12'];

test('Circuits get seeded loops and corkscrews on open shelf, each fed boost rails, the same in Strict and Forgiving', () => {
  const kinds = new Set<string>();
  const withStunts = new Set<string>();
  for (const archetype of CIRCUITS) {
    for (const seed of STUNT_SEEDS) {
      const strict = new CanyonPath(seed, createCanyonTheme(seed, { archetype }), 'circuit', { archetype, forgivingGaps: false });
      const easy = new CanyonPath(seed, createCanyonTheme(seed, { archetype }), 'circuit', { archetype, forgivingGaps: true });
      const shape = (p: CanyonPath) => p.stunts.map((st) => [st.kind, st.sStart, st.sEnd, st.radius]);
      assert.deepEqual(shape(easy), shape(strict), `${seed} ${archetype}: Strict and Forgiving lay out different stunts`);
      const path = strict;
      const L = path.totalLength;
      for (const st of path.stunts) {
        const where = `${seed} ${archetype} ${st.kind} ${st.sStart}-${st.sEnd}`;
        kinds.add(st.kind);
        withStunts.add(archetype);
        assert.ok(st.sStart - 44 > 16 && st.sEnd < L - 60, `${where} too close to the start line`);
        const pad = path.boostPads.find((bp) => bp.sEnd <= st.sStart && bp.sEnd >= st.sStart - 10);
        assert.ok(pad && pad.targetSpeed >= st.minEntrySpeed + 6, `${where} has no boost rails reaching its entry speed`);
        const near = (a: number, b: number) => a < st.sEnd + 16 && b > st.sStart - 36;
        assert.ok(!path.bridges.some((br) => (br.branch ?? 'main') === 'main' && near(br.sStart, br.sEnd)), `${where} on a bridge`);
        assert.ok(!path.jumpCrossings.some((jc) => near(jc.sTakeoff - jc.kickerLength, jc.sLand)), `${where} on a gap jump`);
        assert.ok(!path.layout.tunnels.some((t) => t.branch === 'main' && near(t.sStart, t.sEnd)), `${where} under a roof`);
        assert.ok(!path.layout.hazards.some((h) => near(h.s - 2, h.s + 2)), `${where} runs into a hazard (Lap 2 rockfall included)`);
        assert.ok(!path.layout.kickers.some((k) => k.branch === 'main' && near(k.sStart, k.sEnd)), `${where} on a kicker`);
        const apex = evalStuntFrame(st, st.kind === 'death_loop' ? 0.5 : 0.45, 0).pos;
        assert.ok(apex.y > st.anchorPos.y + 4, `${where} apex only ${(apex.y - st.anchorPos.y).toFixed(1)} m up`);
      }
    }
  }
  assert.deepEqual([...kinds].sort(), ['corkscrew', 'death_loop']);
  for (const archetype of ['stacked_gorge', 'mesa_ring'] as const) assert.ok(withStunts.has(archetype), `${archetype} gets no stunt`);
});

test('Circuit stunts never take the Lap 2 rockfall or the Big Moment', () => {
  const MOMENTS = new Set(['chase', 'rockslide', 'flood', 'storm']);
  // Each of these had both Lap 2 features before circuits got stunts, and the stunt cost one of them
  const fixtures = [
    ['figure_eight', 'RIM-77'],
    ['figure_eight', 'LOOP-3'],
    ['corkscrew_mine', 'RIM-77'],
    ['corkscrew_mine', 'ZION-9'],
    ['stunt_bowl', 'DUST-12'],
    ['stunt_bowl', 'RIM-77'],
  ] as const;
  for (const [archetype, seed] of fixtures) {
    for (const forgivingGaps of [false, true]) {
      const path = new CanyonPath(seed, createCanyonTheme(seed, { archetype }), 'circuit', { archetype, forgivingGaps });
      const where = `${seed} ${archetype} ${forgivingGaps ? 'Forgiving' : 'Strict'}`;
      const rockfall = path.layout.hazards.some((h) => (h.minLap ?? 1) >= 2);
      const moment = path.layout.sections.some((sec) => MOMENTS.has(sec.type));
      // The Stunt Bowl has one open span: the Big Moment's, or the rockfall's when it is too short for a moment
      if (archetype === 'stunt_bowl') assert.ok(moment, `${where} lost its Big Moment`);
      else assert.ok(rockfall && moment, `${where}: rockfall ${rockfall}, Big Moment ${moment}`);
    }
  }
});

test('Props keep clear of circuit loops and corkscrews, not just of the trail under them', () => {
  const opts = { archetype: 'stacked_gorge', forgivingGaps: false } as const;
  const path = new CanyonPath('LOOP-3', createCanyonTheme('LOOP-3', opts), 'circuit', opts);
  const st = path.stunts.find((x) => x.kind === 'death_loop');
  assert.ok(st, 'LOOP-3 stacked_gorge has no loop');
  const clearance = new TrackClearanceIndex(path);
  const apex = evalStuntFrame(st, 0.5, 0).pos;
  assert.ok(clearance.overlapsTrack(apex.x, apex.z, 0.5, apex.y - 1, apex.y + 1, 0.5), 'a prop could sit in the loop apex');
  assert.ok(!clearance.overlapsTrack(apex.x, apex.z, 0.5, apex.y + 12, apex.y + 14, 0.5), 'the sky above the loop is blocked');
});

test('Assisted hands-off riders get through every circuit loop and corkscrew without a wipe-out', () => {
  const input = { ...idleInput(), isTouchActive: true, throttle: true, throttleAxis: 1, steerHold: true };
  let ridden = 0;
  for (const archetype of CIRCUITS) {
    for (const seed of STUNT_SEEDS) {
      const opts = { archetype, forgivingGaps: false } as const;
      const path = new CanyonPath(seed, createCanyonTheme(seed, opts), 'circuit', opts);
      for (const st of path.stunts) {
        const tricks = new TrickSystem();
        const bike = new BikePhysics(path, tricks);
        bike.assist = true;
        bike.autoThrottle = true;
        bike.resetToStart(0, st.sStart - 70);
        let cleared = false;
        let wipeOuts = 0;
        let was = false;
        for (let i = 0; i < 120 * 20 && !cleared; i++) {
          const ev = bike.step(1 / 120, input, false, i / 120);
          if (bike.isRespawning && !was) wipeOuts++;
          was = bike.isRespawning;
          if (ev.clearedStunt === st) cleared = true;
        }
        ridden++;
        assert.ok(cleared && wipeOuts === 0, `${seed} ${archetype} ${st.kind} at ${st.sStart}: cleared ${cleared}, ${wipeOuts} wipe-outs`);
      }
    }
  }
  assert.ok(ridden >= 20, `only ${ridden} circuit stunts ridden`);
});

const TIER_SEEDS = ['LOOP-3', 'RIM-77', 'DUST-12'];

test('Multi-tier circuits keep upper shelves 44 m higher and 34 m further back, and every lap seam is continuous', () => {
  for (const archetype of CIRCUITS) {
    for (const seed of TIER_SEEDS) {
      const opts = { archetype, forgivingGaps: false } as const;
      const path = new CanyonPath(seed, createCanyonTheme(seed, opts), 'circuit', opts);
      const where = `${seed} ${archetype}`;
      let upperRows = 0;
      for (const row of path.dualWallRows) {
        const sides = [
          [row.leftPos, row.leftY, row.leftHighPos, row.leftHighY],
          [row.rightPos, row.rightY, row.rightHighPos, row.rightHighY],
        ] as const;
        for (const [low, lowY, high, highY] of sides) {
          if (!high || highY === undefined) continue;
          upperRows++;
          const out = (p: THREE.Vector3) => Math.hypot(p.x - row.riverCenter.x, p.z - row.riverCenter.z);
          assert.ok(highY - lowY >= 44 - 1e-6, `${where} row ${row.s}: upper shelf only ${(highY - lowY).toFixed(1)} m higher`);
          assert.ok(out(high) - out(low) >= 34 - 1e-6, `${where} row ${row.s}: upper shelf only ${(out(high) - out(low)).toFixed(1)} m back`);
        }
      }
      assert.equal(upperRows > 0, path.hasUpperTiers, `${where}: hasUpperTiers ${path.hasUpperTiers} with ${upperRows} upper rows`);

      const L = path.totalLength;
      for (const branch of ['main', 'alt'] as const) {
        const a = path.samplePath(L - 0.5, branch);
        const b = path.samplePath(0.5, branch);
        assert.ok(a.trailPos.distanceTo(b.trailPos) < 3, `${where} ${branch}: trail jumps ${a.trailPos.distanceTo(b.trailPos).toFixed(2)} m at the seam`);
        assert.ok(a.tangent2D.dot(b.tangent2D) > 0.95, `${where} ${branch}: heading turns at the seam`);
        assert.ok(Math.abs(a.ledgeY - b.ledgeY) < 1, `${where} ${branch}: ledge steps ${(a.ledgeY - b.ledgeY).toFixed(2)} m at the seam`);
        const ga = path.getSurfaceInfo(L - 0.5, 0, undefined, branch).groundY;
        const gb = path.getSurfaceInfo(0.5, 0, undefined, branch).groundY;
        assert.ok(Math.abs(ga - gb) < 1, `${where} ${branch}: ground steps ${(ga - gb).toFixed(2)} m at the seam`);
      }
      for (const s of [0, 1, L * 0.5, L - 1]) {
        for (const ds of [-7, 3, L * 0.25]) {
          const t = path.advanceS(s, ds);
          assert.ok(t >= 0 && t < L, `${where}: advanceS(${s}, ${ds}) = ${t}`);
          const wrapped = (((ds % L) + L * 1.5) % L) - L * 0.5;
          assert.ok(Math.abs(path.wrapDelta(t, s) - wrapped) < 1e-6, `${where}: wrapDelta(${t}, ${s}) is not ${wrapped}`);
        }
      }

      for (const jc of path.jumpCrossings) {
        const need = path.jumpClearSpeedOf(jc);
        assert.ok(need <= jc.minClearSpeed, `${where} ${jc.kind} at ${jc.sTakeoff.toFixed(0)} states ${jc.minClearSpeed} but needs ${need.toFixed(1)}`);
      }
    }
  }
});
