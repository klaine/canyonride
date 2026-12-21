import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { GliderPhysics } from '../src/entities/GliderPhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import type { GliderCourseRig } from '../src/world/GliderCourse';
import type { WorldObstacleIndex } from '../src/world/WorldObstacles';
import type { InputManager } from '../src/core/InputManager';

function makeGlider(seed: string): { glider: GliderPhysics; path: CanyonPath } {
  const path = new CanyonPath(seed, createCanyonTheme(seed), 'glider', {});
  const dw = path.sampleDualWall(16);
  const course = {
    group: new THREE.Group(),
    rings: [],
    thermals: [],
    launchOrigin: new THREE.Vector3(dw.leftPos.x * 0.5 + dw.rightPos.x * 0.5, Math.max(dw.leftY, dw.rightY) + 16, dw.leftPos.z * 0.5 + dw.rightPos.z * 0.5),
    launchForward: new THREE.Vector3(0, 0, -1),
    markRingPassed: () => {},
    reset: () => {},
    update: () => {},
    dispose: () => {},
  } as GliderCourseRig;
  const glider = new GliderPhysics(path, course, new TrickSystem(), { castRay: () => null } as unknown as WorldObstacleIndex);
  return { glider, path };
}

test('glider crash respawn restarts near the altitude lost, not at the rim', () => {
  for (const seed of ['GL-1', 'GL-2']) {
    const { glider, path } = makeGlider(seed);
    const g = glider as unknown as {
      s: number;
      worldPos: THREE.Vector3;
      triggerCrash(label: string, damage: number): void;
      respawnSafeInAir(): void;
    };
    g.s = path.canyonLength * 0.3;
    const dw = path.sampleDualWall(g.s);
    g.worldPos.y = dw.riverY + 2;
    g.triggerCrash('SPLASHED IN RIVER', 32);
    g.respawnSafeInAir();
    const resumeDw = path.sampleDualWall(Math.max(16, g.s));
    assert.ok(glider.worldPos.y <= (resumeDw.leftY + resumeDw.rightY) * 0.5 + 16 + 1e-6);
    assert.ok(glider.worldPos.y < resumeDw.riverY + 60, `${seed}: respawn y ${glider.worldPos.y} river ${resumeDw.riverY}`);
    assert.ok(glider.worldPos.y >= resumeDw.riverY + 38 - 1e-6);
  }
});

test('ring pass needs a downstream crossing of the hoop disc, not a fly-by', () => {
  const { glider } = makeGlider('GL-1');
  const ring = {
    id: 1,
    s: 0,
    position: new THREE.Vector3(0, 100, 0),
    forward: new THREE.Vector3(0, 0, -1),
    radius: 11.8,
    kind: 'sky' as const,
    passed: false,
  };
  const g = glider as unknown as {
    course: GliderCourseRig;
    s: number;
    lastRingMiss: number;
    checkRings(a: THREE.Vector3, b: THREE.Vector3): unknown;
  };
  g.course.rings.push(ring);
  g.course.markRingPassed = () => {
    ring.passed = true;
  };
  g.s = 0;
  // Skimming past the hoop well outside it
  assert.equal(g.checkRings(new THREE.Vector3(16, 100, 20), new THREE.Vector3(16, 100, -20)), null);
  // Crossing the plane outside the hoop
  assert.equal(g.checkRings(new THREE.Vector3(20, 100, 2), new THREE.Vector3(20, 100, -2)), null);
  // Upstream-to-downstream wrong way round (flying backwards)
  assert.equal(g.checkRings(new THREE.Vector3(0, 100, -2), new THREE.Vector3(0, 100, 2)), null);
  // Dead centre from upstream
  assert.equal(g.checkRings(new THREE.Vector3(0, 100, 2), new THREE.Vector3(0, 100, -2)), ring);
  assert.ok(g.lastRingMiss < 0.01);
});

test('glider course mixes in boost rings and slalom ribbons that count once', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  const kinds = new Set<string>();
  for (const seed of ['GL-0', 'GL-1', 'GL-2', 'GL-3', 'GL-4', 'GL-5', 'GL-6', 'GL-7', 'GL-8', 'GL-9', 'GL-10', 'GL-11']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed), 'glider', {});
    const course = buildGliderCourse(path, {} as never);
    for (const r of course.rings) kinds.add(r.kind);
    const ribbons = new Map<number, number>();
    for (const r of course.rings) if (r.kind === 'slalom') ribbons.set(r.ribbonId!, (ribbons.get(r.ribbonId!) ?? 0) + 1);
    for (const n of ribbons.values()) assert.equal(n, 5);
    for (let i = 1; i < course.rings.length; i++) assert.ok(course.rings[i].s >= course.rings[i - 1].s);
    for (let i = 1; i < course.rings.length; i++) {
      const a = course.rings[i - 1];
      const b = course.rings[i];
      if (a.kind === 'slalom' && b.kind === 'slalom' && a.ribbonId !== b.ribbonId) assert.ok(b.s - a.s >= 35, `${seed}: ribbons interleave at s=${a.s}`);
    }
    assert.equal(course.rings[course.rings.length - 1].kind, 'finish');
    const glider = new GliderPhysics(path, course, new TrickSystem(), { castRay: () => null } as unknown as WorldObstacleIndex);
    const singles = course.rings.filter((r) => r.kind !== 'finish' && r.kind !== 'slalom').length;
    assert.equal(glider.totalRings, singles + ribbons.size);
    course.dispose();
  }
  assert.ok(kinds.has('boost') && kinds.has('slalom'), [...kinds].join());
});

test('glider rings stay within a glide of the ring before them and river gates hang over the water', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  for (const seed of ['GL-0', 'GL-1', 'GL-2', 'GL-4', 'GL-8']) {
    const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
    const course = buildGliderCourse(path, {} as never);
    let prev = course.launchOrigin;
    for (const r of course.rings) {
      const run = Math.hypot(r.position.x - prev.x, r.position.z - prev.z);
      // Steepest dive the wing holds is ~54 deg; nothing but a bridge ring sits more than 22 m above the one before
      assert.ok(prev.y - r.position.y <= run * 1.0, `${seed} ring ${r.id}: drop ${prev.y - r.position.y} in ${run} m`);
      if (r.kind !== 'under_bridge' && prev !== course.launchOrigin) {
        assert.ok(r.position.y - prev.y <= 22 + 1e-6, `${seed} ring ${r.id}: climb ${r.position.y - prev.y}`);
      }
      if (r.kind === 'river') {
        const dw = path.sampleDualWall(r.s);
        assert.ok(Math.hypot(r.position.x - dw.riverCenter.x, r.position.z - dw.riverCenter.z) <= 2.01, `${seed} river gate ${r.id} off the water`);
      }
      prev = r.position;
    }
    course.dispose();
  }
});

test('glider rings blocked by a structure slide clear or drop out, a ribbon as a whole', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  const seed = 'GL-2';
  const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
  const plain = buildGliderCourse(path, {} as never);
  const sky = plain.rings.find((r) => r.kind === 'sky' && r.s > 600)!;
  const gate = plain.rings.find((r) => r.kind === 'slalom')!;
  // A pillar 4 m wide through the sky ring's centre, and a solid block swallowing one ribbon gate and everything near it
  const pillar = sky.position.clone();
  const block = gate.position.clone();
  const blocked = (o: THREE.Vector3, d: THREE.Vector3, max: number) => {
    for (let t = 0; t <= max; t += 0.5) {
      const x = o.x + d.x * t;
      const y = o.y + d.y * t;
      const z = o.z + d.z * t;
      if (Math.hypot(x - pillar.x, z - pillar.z) < 2) return true;
      if (Math.abs(x - block.x) < 60 && Math.abs(y - block.y) < 30 && Math.abs(z - block.z) < 60) return true;
    }
    return false;
  };
  const course = buildGliderCourse(path, {} as never, blocked);
  const moved = course.rings.find((r) => r.id === sky.id);
  assert.ok(!moved || moved.position.distanceTo(pillar) >= sky.radius + 2, 'sky ring still threaded by the pillar');
  assert.equal(course.rings.filter((r) => r.ribbonId === gate.ribbonId).length, 0, 'blocked ribbon kept some of its gates');
  for (const r of course.rings) {
    if (r.kind === 'slalom') assert.equal(course.rings.filter((o) => o.ribbonId === r.ribbonId).length, 5);
  }
  plain.dispose();
  course.dispose();
});

test('a thin spire inside a hoop between coarse probe rays still moves the ring', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  const seed = 'GL-2';
  const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
  const plain = buildGliderCourse(path, {} as never);
  const sky = plain.rings.find((r) => r.kind === 'sky' && r.s > 600)!;
  // A 2 m spire 80% of the way out, 11.25 deg round the disc: halfway between two rays of a 16-ray probe
  const side = new THREE.Vector3(-sky.forward.z, 0, sky.forward.x).normalize();
  const up = new THREE.Vector3().crossVectors(side, sky.forward).normalize();
  const a = (11.25 * Math.PI) / 180;
  const spire = sky.position.clone().addScaledVector(side, Math.cos(a) * sky.radius * 0.8).addScaledVector(up, Math.sin(a) * sky.radius * 0.8);
  const blocked = (o: THREE.Vector3, d: THREE.Vector3, max: number) => {
    for (let t = 0; t <= max; t += 0.1) {
      if (Math.hypot(o.x + d.x * t - spire.x, o.y + d.y * t - spire.y, o.z + d.z * t - spire.z) < 1) return true;
    }
    return false;
  };
  const course = buildGliderCourse(path, {} as never, blocked);
  const moved = course.rings.find((r) => r.id === sky.id);
  assert.ok(!moved || moved.position.distanceTo(spire) >= sky.radius + 1, 'sky ring still has the spire inside its hoop');
  plain.dispose();
  course.dispose();
});

test('a blocked slalom gate only slides back toward its ribbon line, never further out', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  const seed = 'GL-2';
  const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
  const plain = buildGliderCourse(path, {} as never);
  const first = plain.rings.find((r) => r.kind === 'slalom')!;
  // Two neighbouring gates, so one sits on each side of the line
  const gates = plain.rings.filter((r) => r.ribbonId === first.ribbonId).slice(1, 3);
  const offset = (r: { s: number; position: THREE.Vector3; forward: THREE.Vector3 }) => {
    const dw = path.sampleDualWall(r.s);
    const mx = (dw.leftPos.x + dw.rightPos.x) * 0.5;
    const mz = (dw.leftPos.z + dw.rightPos.z) * 0.5;
    const n = Math.hypot(r.forward.x, r.forward.z);
    return ((r.position.x - mx) * -r.forward.z + (r.position.z - mz) * r.forward.x) / n;
  };
  const rocks = gates.map((g) => g.position.clone());
  const blocked = (o: THREE.Vector3, d: THREE.Vector3, max: number) => {
    for (let t = 0; t <= max; t += 0.25) {
      for (const p of rocks) if (Math.hypot(o.x + d.x * t - p.x, o.y + d.y * t - p.y, o.z + d.z * t - p.z) < 1) return true;
    }
    return false;
  };
  const course = buildGliderCourse(path, {} as never, blocked);
  for (const g of gates) {
    const moved = course.rings.find((r) => r.id === g.id)!;
    assert.ok(moved, 'ribbon dropped though a gate could slide inward');
    assert.ok(Math.abs(offset(moved)) <= Math.abs(offset(g)) + 0.01, `gate ${g.id} slid outward: ${offset(g).toFixed(1)} -> ${offset(moved).toFixed(1)}`);
  }
  plain.dispose();
  course.dispose();
});

test('a finish gate with rock in its hoop is moved clear, never dropped', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  const seed = 'GL-10';
  const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
  const plain = buildGliderCourse(path, {} as never);
  const fin = plain.rings[plain.rings.length - 1];
  assert.equal(fin.kind, 'finish');
  // A pillar 4 m wide standing 17 m to one side of the gate's centre, inside its 20 m hoop
  const side = new THREE.Vector3(-fin.forward.z, 0, fin.forward.x).normalize();
  const pillar = fin.position.clone().addScaledVector(side, 17);
  const blocked = (o: THREE.Vector3, d: THREE.Vector3, max: number) => {
    for (let t = 0; t <= max; t += 0.5) {
      if (Math.hypot(o.x + d.x * t - pillar.x, o.z + d.z * t - pillar.z) < 2) return true;
    }
    return false;
  };
  const course = buildGliderCourse(path, {} as never, blocked);
  const moved = course.rings[course.rings.length - 1];
  assert.equal(moved.kind, 'finish');
  assert.ok(Math.hypot(moved.position.x - pillar.x, moved.position.z - pillar.z) >= fin.radius + 2, 'finish hoop still around the pillar');
  plain.dispose();
  course.dispose();
});

test('a crashed glider respawns in open air, not facing rock', () => {
  const { glider, path } = makeGlider('GL-2');
  const g = glider as unknown as {
    s: number;
    worldPos: THREE.Vector3;
    obstacles: { castRay: (o: THREE.Vector3, d: THREE.Vector3, max: number) => unknown };
    triggerCrash(label: string, damage: number): void;
    respawnSafeInAir(): void;
  };
  g.s = path.canyonLength * 0.8;
  const dw = path.sampleDualWall(g.s);
  // Solid rock up to 30 m above the usual respawn height
  const roof = dw.riverY + 38 + 30;
  g.obstacles.castRay = (o, d, max) =>
    o.y + Math.min(0, d.y) * max < roof ? { distance: 1, point: o.clone(), normal: new THREE.Vector3(0, 1, 0) } : null;
  g.worldPos.y = dw.riverY + 2;
  g.triggerCrash('SPLASHED IN RIVER', 32);
  g.respawnSafeInAir();
  assert.ok(glider.worldPos.y - 4 >= roof, `respawn y ${glider.worldPos.y} inside rock below ${roof}`);
  assert.ok(glider.worldPos.y <= roof + 12, `respawn y ${glider.worldPos.y} lifted further than needed`);
});

test('a glider course with slalom ribbons can set the ribbon goal, cleared by threading a whole ribbon', async () => {
  const { chooseGoals, createTally, tallyCallout, goalState } = await import('../src/core/Goals');
  let offered = 0;
  for (let i = 0; i < 40; i++) {
    const seed = `GL-${i}`;
    const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
    // No ribbons on the course, no ribbon goal
    assert.ok(chooseGoals(path, 150, true, 12, 0).every((g) => g.id !== 'glider_ribbon'));
    const goal = chooseGoals(path, 150, true, 12, 2).find((g) => g.id === 'glider_ribbon');
    if (!goal) continue;
    offered++;
    const tally = createTally();
    tallyCallout(tally, { label: 'GATE', points: 120, kind: 'bonus' } as never);
    assert.equal(goalState(goal, tally), 'open');
    tallyCallout(tally, { label: 'RIBBON CLEARED', points: 800, kind: 'bonus' } as never);
    assert.equal(goalState(goal, tally), 'done');
  }
  assert.ok(offered > 0, 'no seed offered the ribbon goal');
});

test('hugging a wall with barrel rolls fades their pay and raises the multiplier at most once per 3 s', () => {
  const path = new CanyonPath('GL-1', createCanyonTheme('GL-1'), 'glider', {});
  const dw = path.sampleDualWall(16);
  const course = {
    group: new THREE.Group(),
    rings: [],
    thermals: [],
    launchOrigin: new THREE.Vector3(dw.leftPos.x * 0.5 + dw.rightPos.x * 0.5, Math.max(dw.leftY, dw.rightY) + 16, dw.leftPos.z * 0.5 + dw.rightPos.z * 0.5),
    launchForward: new THREE.Vector3(0, 0, -1),
    markRingPassed: () => {},
    reset: () => {},
    update: () => {},
    dispose: () => {},
  } as GliderCourseRig;
  // A wall 4.5 m off every horizontal probe: close enough to skim, too far for the wingtip and nose collision rays
  const wall = {
    castRay: (_o: THREE.Vector3, d: THREE.Vector3, max: number) =>
      Math.abs(d.y) < 0.5 && max >= 4.5 ? { distance: 4.5, point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) } : null,
  } as unknown as WorldObstacleIndex;
  const tricks = new TrickSystem();
  const glider = new GliderPhysics(path, course, tricks, wall);
  const rollPays: number[] = [];
  tricks.setCalloutListener((c) => {
    if (c.label === 'PROXIMITY BARREL ROLL!') rollPays.push(c.points / tricks.multiplier);
  });
  const input = { airPitchAxis: 0, steerAxis: 0, jumpHeld: false, shift: false, nacHeld: false, supermanHeld: false, controlSensitivity: 1 };
  const dt = 1 / 120;
  for (let i = 0; i < 120 * 12; i++) {
    input.nacHeld = i % 12 < 6; // mash roll
    glider.step(dt, input as unknown as InputManager);
  }
  assert.ok(glider.skimsScored >= 6, `only ${glider.skimsScored} skims`);
  assert.ok(rollPays.length >= 6, `only ${rollPays.length} proximity rolls`);
  // 12 s of wall-hugging: one bump at the start and one per 3 s after it
  assert.ok(tricks.multiplier <= 5, `multiplier x${tricks.multiplier}`);
  assert.ok(rollPays[rollPays.length - 1] < rollPays[0] * 0.2, `roll pay ${rollPays.join(',')}`);
});

function gliderInput(pull = 0): InputManager {
  return {
    airPitchAxis: pull, steerAxis: 0, jumpHeld: false, shift: false, nacHeld: false, supermanHeld: false,
    controlSensitivity: 1,
  } as unknown as InputManager;
}

test('glider courses keep rings above the river, in order of s, finish last', async () => {
  const { buildGliderCourse } = await import('../src/world/GliderCourse');
  for (let i = 0; i < 8; i++) {
    const seed = `GL-${i}`;
    const path = new CanyonPath(seed, createCanyonTheme(seed, { route: 'glider' }), 'glider', {});
    const course = buildGliderCourse(path, { uTime: { value: 0 } } as never);
    assert.ok(course.rings.length > 3, `${seed}: ${course.rings.length} rings`);
    assert.equal(course.rings[course.rings.length - 1].kind, 'finish');
    for (let k = 0; k < course.rings.length; k++) {
      const r = course.rings[k];
      if (k > 0) assert.ok(r.s >= course.rings[k - 1].s - 1e-6, `${seed} ring ${r.id} out of order`);
      assert.ok(r.position.y >= path.sampleDualWall(r.s).riverY + r.radius + 1.5 - 1e-6, `${seed} ring ${r.id} dips into the river`);
    }
    course.dispose();
  }
});

test('a hands-off glide keeps flying speed and never gains altitude', () => {
  const { glider } = makeGlider('GL-3');
  glider.resetToStart();
  const input = gliderInput();
  const y0 = glider.worldPos.y;
  let top = y0;
  for (let i = 0; i < 120 * 12; i++) {
    glider.step(1 / 120, input);
    top = Math.max(top, glider.worldPos.y);
    assert.ok(Number.isFinite(glider.worldPos.y) && glider.speed >= 13.5 - 0.5 && glider.speed <= 64 + 0.5, `speed ${glider.speed} at ${i}`);
  }
  assert.ok(top <= y0 + 1, `climbed ${top - y0} m with no input`);
});

test('holding pull-up stalls the glider instead of climbing indefinitely', () => {
  const { glider } = makeGlider('GL-3');
  glider.resetToStart();
  const input = gliderInput(1);
  const y0 = glider.worldPos.y;
  let top = y0;
  for (let i = 0; i < 120 * 20; i++) {
    glider.step(1 / 120, input);
    top = Math.max(top, glider.worldPos.y);
  }
  assert.ok(top <= y0 + 20, `zoomed ${top - y0} m up on pull-up alone`);
});
