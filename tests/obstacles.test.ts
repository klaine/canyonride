import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WorldObstacleIndex } from '../src/world/WorldObstacles';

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
});
