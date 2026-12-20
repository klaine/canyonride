import * as THREE from 'three';
import type { CanyonPath } from './CanyonPath';
import { NuggetCollector, placeNuggets } from './Pickups';

/**
 * Draws the seed's gold nuggets as one InstancedMesh (emissive, no lights, so it is mobile-lite safe).
 * In split-screen a nugget stays visible until every rider has taken it; each rider still scores their own.
 */
export class GoldNuggetRig {
  readonly collector: NuggetCollector;
  readonly mesh: THREE.InstancedMesh;
  private readonly positions: Float32Array;
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(path: CanyonPath) {
    const spots = placeNuggets(path);
    this.collector = new NuggetCollector(spots, path);
    this.positions = new Float32Array(spots.length * 3);
    spots.forEach((n, i) => {
      const p = path.toWorld(n.s, n.d, n.y, n.branch);
      this.positions.set([p.x, p.y, p.z], i * 3);
    });
    const geometry = new THREE.IcosahedronGeometry(0.3, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffc640,
      metalness: 0.8,
      roughness: 0.3,
      emissive: 0xa06a00,
      emissiveIntensity: 0.7,
      flatShading: true,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, spots.length));
    this.mesh.count = spots.length;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'GoldNuggets';
  }

  /** Spins the nuggets and hides the ones the given riders have all taken. */
  update(time: number, players: number): void {
    const spots = this.collector.spots;
    for (let i = 0; i < spots.length; i++) {
      if (this.collector.isTakenByAll(players, i)) {
        this.mesh.setMatrixAt(i, this.zero);
        continue;
      }
      const o = i * 3;
      this.pos.set(this.positions[o], this.positions[o + 1] + Math.sin(time * 2.4 + i * 0.9) * 0.12, this.positions[o + 2]);
      this.euler.set(0.5 + i, time * 2.2 + i * 1.3, 0.3 * i);
      this.quat.setFromEuler(this.euler);
      // Each nugget its own lumpy shape
      this.scale.set(1 + ((i * 37) % 5) * 0.08, 0.8 + ((i * 53) % 4) * 0.07, 1 + ((i * 11) % 3) * 0.1);
      this.matrix.compose(this.pos, this.quat, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
