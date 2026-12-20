import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { GliderPhysics } from '../src/entities/GliderPhysics';
import { TrickSystem } from '../src/entities/TrickSystem';
import type { GliderCourseRig } from '../src/world/GliderCourse';
import type { WorldObstacleIndex } from '../src/world/WorldObstacles';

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
