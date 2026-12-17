import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonPath } from './CanyonPath';

/** How a hazard's rocks & logs reach the instanced prop batches. All angles in radians, sizes in metres. */
export interface HazardPlacer {
  /** Horizontal radius & vertical extent of rock variant `v` at scale 1. */
  rockExtent: (v: number) => { radius: number; minY: number; maxY: number };
  rock: (v: number, position: THREE.Vector3, rotation: THREE.Euler, scale: THREE.Vector3, groundY: number, sAt: number) => void;
  log: (position: THREE.Vector3, rotation: THREE.Euler, scale: THREE.Vector3) => void;
}

/** Rounded boulders, rough blocks, pebbles and cave stalagmites among the shared rock variants. */
const BOULDERS = [3, 4] as const;
const BLOCKS = [0, 1] as const;
const PEBBLES = [5, 6] as const;
const CAVE_STALAGMITE = 8;

/** Share of a boulder's height that sits below the dirt. */
const BURIED = 0.22;

/** Places what the rider sees for every hazard centred in [sStart, sEnd), matching the sizes the physics uses. */
export function placeHazards(path: CanyonPath, sStart: number, sEnd: number, place: HazardPlacer): void {
  const at = (s: number, d: number, y: number, followRelief = false) => {
    const ps = path.samplePath(s, 'main');
    const rel = followRelief ? path.relief.height(s, d, ps.halfWidth, 'main') : 0;
    return new THREE.Vector3(ps.trailPos.x + ps.right2D.x * d, ps.ledgeY + rel + y, ps.trailPos.z + ps.right2D.z * d);
  };

  for (const h of path.layout.hazards) {
    if ((h.minLap ?? 1) > 1) continue;
    if (h.s < sStart || h.s >= sEnd) continue;
    const rng = new SeededRandom(`${path.seed}-hazard-${h.id}`);
    const ps = path.samplePath(h.s, 'main');
    const scatter = (count: number, reach: number, min: number, max: number) => {
      for (let i = 0; i < count; i++) {
        const angle = rng.range(0, Math.PI * 2);
        const dist = h.halfSpan * 0.8 + rng.next() * reach;
        const s = h.s + Math.sin(angle) * dist;
        const d = h.d + Math.cos(angle) * dist;
        if (Math.abs(d) > ps.halfWidth - 0.2) continue;
        const size = rng.range(min, max);
        place.rock(
          rng.pick(PEBBLES),
          at(s, d, size * 0.15),
          new THREE.Euler(rng.range(-0.3, 0.3), rng.range(0, 6.28), rng.range(-0.3, 0.3)),
          new THREE.Vector3(size, size * rng.range(0.6, 0.9), size * rng.range(0.8, 1.2)),
          ps.ledgeY,
          s
        );
      }
    };

    if (h.kind === 'boulder') {
      const inCave = path.tunnelCover(h.s) > 0.35;
      const v = inCave ? CAVE_STALAGMITE : rng.pick(BOULDERS);
      const extent = place.rockExtent(v);
      const wide = h.halfSpan / extent.radius;
      const tall = h.height / ((extent.maxY - extent.minY) * (1 - BURIED));
      const base = extent.minY + (extent.maxY - extent.minY) * BURIED;
      place.rock(
        v,
        at(h.s, h.d, -base * tall, true),
        new THREE.Euler(0, rng.range(0, 6.28), 0),
        new THREE.Vector3(wide, tall, wide),
        ps.ledgeY + path.relief.height(h.s, h.d, ps.halfWidth, 'main'),
        h.s
      );
      scatter(7, 1.5, 0.05, 0.2);
    } else if (h.kind === 'spine') {
      // Standing slabs shoulder to shoulder, tallest in the middle
      const lean = path.samplePath(h.s, 'main').wallSide || -1;
      for (let along = -h.length / 2 + 0.7; along < h.length / 2 - 0.4; along += rng.range(1.15, 1.7)) {
        const s = h.s + along;
        const taper = 1 - Math.abs(along / (h.length / 2)) ** 6 * 0.5;
        const v = rng.pick(BLOCKS);
        const extent = place.rockExtent(v);
        const wide = (h.halfSpan * rng.range(0.95, 1.12)) / extent.radius;
        const tall = (h.height * taper * rng.range(0.8, 1.25)) / ((extent.maxY - extent.minY) * (1 - BURIED));
        const base = extent.minY + (extent.maxY - extent.minY) * BURIED;
        const ledge = path.samplePath(s, 'main').ledgeY;
        place.rock(
          v,
          at(s, h.d + rng.range(-0.12, 0.12), -base * tall),
          new THREE.Euler(0, rng.range(0, 6.28), lean * rng.range(-0.05, 0.12)),
          new THREE.Vector3(wide, tall, wide * rng.range(0.9, 1.2)),
          ledge,
          s
        );
      }
    } else if (h.kind === 'log') {
      // The trunk lies square across the trail, seated into the relief rut so it never hovers
      const radius = h.height * 0.55;
      place.log(
        at(h.s, h.d, h.height - radius, true),
        new THREE.Euler(rng.range(0, 6.28), Math.atan2(-ps.right2D.z, ps.right2D.x) + rng.range(-0.06, 0.06), 0, 'YXZ'),
        new THREE.Vector3(h.halfSpan, radius, radius)
      );
      scatter(5, 1.2, 0.04, 0.12);
    } else if (h.kind === 'washout') {
      // Broken blocks hanging on the rim and lying where the ledge used to be
      const inner = h.d - Math.sign(h.d) * h.halfSpan;
      const outward = Math.sign(h.d);
      for (let i = 0; i < 16; i++) {
        const onEnd = rng.chance(0.6);
        const along = onEnd ? rng.pick([-1, 1] as const) * (h.length / 2 - rng.range(-0.1, 0.9)) : rng.range(-0.4, 0.4) * h.length;
        const d = inner + outward * (onEnd ? rng.range(0.6, h.halfSpan * 2 - 1) : rng.range(0.2, 1.1));
        const s = h.s + along;
        const size = rng.range(0.22, 0.62);
        const pitY = path.pitDepth(s, d);
        const localLedgeY = path.samplePath(s, 'main').ledgeY;
        place.rock(
          rng.pick(BLOCKS),
          at(s, d, -pitY - size * 0.35),
          new THREE.Euler(rng.range(-0.5, 0.5), rng.range(0, 6.28), rng.range(-0.5, 0.5)),
          new THREE.Vector3(size * rng.range(0.9, 1.4), size * rng.range(0.6, 1), size),
          localLedgeY - pitY,
          s
        );
      }
    }
  }
}

/** A dead trunk lying along X from -1 to 1 with radius 1: split bark, snapped ends, a few broken branch stubs. */
export function createFallenTrunkGeometry(): THREE.BufferGeometry {
  const rng = new SeededRandom('fallen-trunk-v1');
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const bark = new THREE.Color(0x6b5540);
  const bleached = new THREE.Color(0xcdbb9e);
  const heart = new THREE.Color(0xb08a5a);
  const tint = new THREE.Color();

  const limb = (from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number, rings: number, sides: number) => {
    const base = positions.length / 3;
    const axis = to.clone().sub(from).normalize();
    const u = new THREE.Vector3(0, 1, 0).cross(axis);
    if (u.lengthSq() < 0.01) u.set(1, 0, 0);
    u.normalize();
    const v = new THREE.Vector3().crossVectors(axis, u);
    const phase = rng.range(0, 6.28);
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const centre = from.clone().lerp(to, t);
      for (let k = 0; k < sides; k++) {
        const angle = (k / sides) * Math.PI * 2;
        const groove = Math.sin(angle * 5 + phase + t * 1.6) * 0.07 + Math.sin(angle * 9 - t * 2.3) * 0.04;
        const swell = 1 + groove + 0.07 * Math.sin(t * 9 + phase);
        const radius = (r0 + (r1 - r0) * t) * swell;
        // Snapped ends are jagged rather than sawn
        const snap = r === 0 || r === rings ? rng.range(-0.05, 0.05) : 0;
        const p = centre
          .clone()
          .addScaledVector(u, Math.cos(angle) * radius)
          .addScaledVector(v, Math.sin(angle) * radius)
          .addScaledVector(axis, snap);
        positions.push(p.x, p.y, p.z);
        tint.copy(bark).lerp(bleached, Math.max(0, Math.min(1, 0.45 + groove * 5 + rng.range(-0.12, 0.12))));
        colors.push(tint.r, tint.g, tint.b);
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let k = 0; k < sides; k++) {
        const a = base + r * sides + k;
        const b = base + r * sides + ((k + 1) % sides);
        indices.push(a, a + sides, b, b, a + sides, b + sides);
      }
    }
    for (const [ring, centre, flip] of [[0, from, 1], [rings, to, 0]] as const) {
      const first = positions.length / 3;
      for (let k = 0; k < sides; k++) {
        const i = (base + ring * sides + k) * 3;
        positions.push(positions[i], positions[i + 1], positions[i + 2]);
        colors.push(heart.r * 0.7, heart.g * 0.7, heart.b * 0.7);
      }
      positions.push(centre.x, centre.y, centre.z);
      colors.push(heart.r, heart.g, heart.b);
      for (let k = 0; k < sides; k++) {
        const a = first + k;
        const b = first + ((k + 1) % sides);
        if (flip) indices.push(a, b, first + sides);
        else indices.push(b, a, first + sides);
      }
    }
  };

  limb(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), 1, 0.84, 14, 14);
  for (let i = 0; i < 5; i++) {
    const x = rng.range(-0.75, 0.85);
    const angle = rng.range(0, Math.PI * 2);
    const out = new THREE.Vector3(0, Math.cos(angle), Math.sin(angle));
    const length = rng.range(1.5, 2.3);
    limb(new THREE.Vector3(x, 0, 0), new THREE.Vector3(x + rng.range(-0.08, 0.14), 0, 0).addScaledVector(out, length), 0.26, 0.13, 2, 6);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
