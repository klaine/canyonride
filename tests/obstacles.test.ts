import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { COLLIDER_OFF, WorldObstacleIndex } from '../src/world/WorldObstacles';

test('grouped structure rays match a brute-force raycaster', () => {
  // A long, rotated, translated tube of many triangles (well above the grouping threshold).
  const geo = new THREE.CylinderGeometry(6, 6, 120, 24, 40, true);
  assert.ok(geo.index!.count / 3 > 256);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.rotation.set(0.3, 0.7, 1.2);
  mesh.position.set(10, 20, -5);
  const root = new THREE.Group();
  root.add(mesh);
  root.updateMatrixWorld(true);

  const index = new WorldObstacleIndex([], [], [], [{ sStart: 0, sEnd: 1, object: root }], true);
  const rc = new THREE.Raycaster();
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  let hits = 0;
  for (let i = 0; i < 300; i++) {
    const o = new THREE.Vector3(rnd() * 80 - 40, rnd() * 80 - 20, rnd() * 80 - 45);
    const d = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    rc.set(o, d);
    rc.far = 100;
    const ref = rc.intersectObject(mesh, false);
    const got = index.castRay(o, d, 100, 0);
    if (ref.length === 0) {
      assert.equal(got, null);
    } else {
      hits++;
      assert.ok(got);
      assert.ok(Math.abs(got!.distance - ref[0].distance) < 1e-3, `ray ${i}`);
    }
  }
  assert.ok(hits > 20);

  // Short segments (the chase camera's ray) skip groups past their end but must still find every hit before it.
  let shortHits = 0;
  for (let i = 0; i < 300; i++) {
    const o = new THREE.Vector3(rnd() * 80 - 40, rnd() * 80 - 20, rnd() * 80 - 45);
    const d = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    rc.set(o, d);
    rc.far = 14;
    const ref = rc.intersectObject(mesh, false);
    const got = index.rayDistance(o, d, 14, 0);
    if (ref.length === 0) {
      assert.equal(got, Infinity, `short ray ${i}`);
    } else {
      shortHits++;
      assert.ok(Math.abs(got - ref[0].distance) < 1e-3, `short ray ${i}`);
    }
  }
  assert.ok(shortHits > 5);

  // Vertices that move after indexing (a collapsing deck) rebuild the group boxes instead of going stale.
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let v = 0; v < pos.count; v++) {
    if (v % 3 === 0) pos.setXYZ(v, pos.getX(v) * 0.6, pos.getY(v) * 0.8, pos.getZ(v) * 0.6);
  }
  pos.needsUpdate = true;
  let movedHits = 0;
  for (let i = 0; i < 300; i++) {
    const o = new THREE.Vector3(rnd() * 80 - 40, rnd() * 80 - 20, rnd() * 80 - 45);
    const d = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    rc.set(o, d);
    rc.far = 100;
    const ref = rc.intersectObject(mesh, false);
    const got = index.rayDistance(o, d, 100, 0);
    if (ref.length === 0) {
      assert.equal(got, Infinity, `moved ray ${i}`);
    } else {
      movedHits++;
      assert.ok(Math.abs(got - ref[0].distance) < 1e-3, `moved ray ${i}`);
    }
  }
  assert.ok(movedHits > 20);
});

test('chase camera pulls in fast in front of an obstacle and eases back out slowly', async () => {
  const { CanyonPath } = await import('../src/world/CanyonPath');
  const { createCanyonTheme } = await import('../src/world/CanyonTheme');
  const { BikePhysics } = await import('../src/entities/BikePhysics');
  const { TrickSystem } = await import('../src/entities/TrickSystem');
  const { CameraRig } = await import('../src/camera/CameraRig');
  const path = new CanyonPath('KAIBAB-402', createCanyonTheme('KAIBAB-402'), 'descent', {});
  const bike = new BikePhysics(path, new TrickSystem());
  bike.resetToStart();
  const rig = new CameraRig(1.6);
  rig.setMode('third');
  rig.reset(bike, path);
  const step = (n: number) => {
    for (let i = 0; i < n; i++) rig.update(1 / 60, 0, bike, null, path, false);
  };
  step(30);
  const pivot = bike.renderPos.clone();
  pivot.y += 1.2;
  const free = rig.camera.position.distanceTo(pivot);
  assert.ok(free > 3, `free chase distance ${free}`);

  // A deck-sized slab across the chest-to-lens line, 2 m from the rider's chest.
  const dir = rig.camera.position.clone().sub(pivot).normalize();
  const slab = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 0.3), new THREE.MeshBasicMaterial());
  slab.position.copy(pivot).addScaledVector(dir, 2.15);
  slab.lookAt(pivot);
  const root = new THREE.Group();
  root.add(slab);
  root.updateMatrixWorld(true);
  const index = new WorldObstacleIndex([], [], [], [{ sStart: 0, sEnd: path.totalLength, object: root }], true);
  const hitDist = index.rayDistance(pivot, dir, 20, bike.s);
  assert.ok(Math.abs(hitDist - 2) < 0.05, `slab at ${hitDist}`);
  assert.equal(index.castRay(pivot, dir, 20, bike.s)!.distance, hitDist);
  assert.equal(index.rayDistance(pivot, dir.clone().negate(), 20, bike.s), Infinity);

  rig.occluder = index;
  step(12); // 0.2 s
  const pulled = rig.camera.position.distanceTo(pivot);
  assert.ok(pulled < hitDist - 0.25 && pulled > 0.85, `pulled in to ${pulled}`);

  // Obstacle switched off: the lens does not jump back, it eases out over a couple of seconds.
  root.userData[COLLIDER_OFF] = true;
  step(6); // 0.1 s
  const easing = rig.camera.position.distanceTo(pivot);
  assert.ok(easing < pulled + 0.6 * (free - pulled), `eased to ${easing} of ${free}`);
  step(240);
  assert.ok(Math.abs(rig.camera.position.distanceTo(pivot) - free) < 0.05);

  // A respawn snaps to the new world's answer instead of easing from a stale pull.
  root.userData[COLLIDER_OFF] = false;
  rig.reset(bike, path);
  rig.occluder = index;
  step(1);
  assert.ok(rig.camera.position.distanceTo(pivot) < hitDist);
});
