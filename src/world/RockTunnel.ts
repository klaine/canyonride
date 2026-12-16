import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonPath } from './CanyonPath';
import type { Stretch } from './RunLayout';
import { TUNNEL_DARKNESS } from './CanyonTerrainKernel';

const ROW_STEP = 1.6;
/** Windows onto the gorge: how far apart, how long, and which part of the wall profile they cut out. */
const WINDOW_EVERY = 27;
const WINDOW_LENGTH = 7;
const WINDOW_FROM = 3;
const WINDOW_TO = 7;

/**
 * The tunnel's cross-section, from below the gorge-side ledge up, over, and into the cliff.
 * `w` is metres past the trail's edge on that side (- = over the trail), `y` metres above the ledge.
 */
const INNER: readonly { side: 'gorge' | 'roof' | 'cliff'; w: number; y: number }[] = [
  { side: 'gorge', w: 0.1, y: -2.5 },
  { side: 'gorge', w: -0.15, y: -0.2 },
  { side: 'gorge', w: -0.1, y: 0.7 },
  { side: 'gorge', w: 0.05, y: 1.5 },
  { side: 'gorge', w: 0.1, y: 2.6 },
  { side: 'gorge', w: 0, y: 3.6 },
  { side: 'gorge', w: -0.4, y: 4.7 },
  { side: 'gorge', w: -1.3, y: 5.7 },
  { side: 'roof', w: -0.45, y: 6.7 },
  { side: 'roof', w: 0, y: 7.1 },
  { side: 'roof', w: 0.5, y: 6.9 },
  { side: 'cliff', w: 0.2, y: 6.3 },
  { side: 'cliff', w: 3.4, y: 6.1 },
];
const OUTER: typeof INNER = [
  { side: 'gorge', w: 0.4, y: -11 },
  { side: 'gorge', w: 1.5, y: -5.5 },
  { side: 'gorge', w: 2.4, y: -1.2 },
  { side: 'gorge', w: 2.6, y: 1.2 },
  { side: 'gorge', w: 2.6, y: 3.4 },
  { side: 'gorge', w: 2.5, y: 5.6 },
  { side: 'gorge', w: 1.9, y: 7.8 },
  { side: 'gorge', w: 0.4, y: 9.6 },
  { side: 'roof', w: -0.5, y: 10.9 },
  { side: 'roof', w: 0, y: 12.1 },
  { side: 'roof', w: 0.5, y: 13.6 },
  { side: 'cliff', w: 0.6, y: 15.2 },
  { side: 'cliff', w: 6.5, y: 17.5 },
];

/** A shell of rock over the trail, leaning out from the cliff, with windows onto the gorge. */
export function buildTunnelGeometry(path: CanyonPath, tunnel: Stretch): THREE.BufferGeometry {
  const rng = new SeededRandom(`${path.seed}-tunnel-${Math.round(tunnel.sStart)}`);
  const rows = Math.ceil((tunnel.sEnd - tunnel.sStart) / ROW_STEP) + 1;
  const step = (tunnel.sEnd - tunnel.sStart) / (rows - 1);
  const cols = INNER.length;
  const firstWindow = rng.range(16, 22);
  const { noise } = path;

  const isWindow = (row: number, col: number) => {
    if (col < WINDOW_FROM - 1 || col >= WINDOW_TO - 1) return false;
    const along = (row + 0.5) * step - firstWindow;
    if (along < 0 || (row + 1) * step > tunnel.sEnd - tunnel.sStart - 12) return false;
    return along % WINDOW_EVERY < WINDOW_LENGTH;
  };

  const positions: number[] = [];
  const meta: number[] = [];
  const point = (profile: typeof INNER, row: number, col: number): THREE.Vector3 => {
    // The mouths are ragged: each strand of rock ends at its own length
    const atEnd = row === 0 ? -1 : row === rows - 1 ? 1 : 0;
    const s = tunnel.sStart + row * step + atEnd * (1.2 + 1.8 * noise.noise2D(col * 0.9, tunnel.sStart * 0.1 + atEnd));
    const ps = path.samplePath(s, 'main');
    const cliff = ps.wallSide || -1;
    const { side, w, y } = profile[col];
    const outer = profile === OUTER;
    const across =
      side === 'gorge' ? -(ps.halfWidth + w) : side === 'cliff' ? ps.halfWidth + 1.2 + w : ps.halfWidth * 2 * w;
    // Rock noise only ever pushes away from the space the rider needs
    const rough = noise.fbm2D(s * 0.16 + (outer ? 40 : 0), col * 0.55 + tunnel.sStart, 3);
    const chunk = Math.abs(noise.noise2D(s * 0.42, col * 1.3 + (outer ? 9 : 0)));
    const push = outer ? rough * 2.8 + chunk * 1.5 : Math.max(0, rough * 0.7 + chunk * 0.5);
    const sideways = side === 'gorge' ? -push : side === 'cliff' ? push * 0.4 : 0;
    const upward = y > 4 ? push * 0.9 : 0;
    const d = (across + sideways) * cliff;
    return new THREE.Vector3(
      ps.trailPos.x + ps.right2D.x * d,
      ps.ledgeY + y + upward,
      ps.trailPos.z + ps.right2D.z * d
    );
  };

  // Unshared vertices per quad keep the rock faceted, like the cliffs around it
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, dark: number) => {
    for (const p of [a, b, c, b, d, c]) {
      positions.push(p.x, p.y, p.z);
      meta.push(0, dark > 0 ? 0.86 : 0, dark);
    }
  };

  const inner = Array.from({ length: rows }, (_, r) => INNER.map((_p, c) => point(INNER, r, c)));
  const outer = Array.from({ length: rows }, (_, r) => OUTER.map((_p, c) => point(OUTER, r, c)));
  // Quads are wound for a cliff on the rider's left; mirror them when it is on the right
  const mirrored = (path.samplePath((tunnel.sStart + tunnel.sEnd) / 2, 'main').wallSide || -1) === 1;
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, dark: number) =>
    mirrored ? quad(a, c, b, d, dark) : quad(a, b, c, d, dark);

  for (let r = 0; r < rows - 1; r++) {
    const dark = TUNNEL_DARKNESS * path.tunnelCover(tunnel.sStart + (r + 0.5) * step);
    for (let c = 0; c < cols - 1; c++) {
      if (isWindow(r, c)) {
        // Edges of the opening: join the inner & outer skins wherever the neighbour is solid
        const i = inner;
        const o = outer;
        if (!isWindow(r - 1, c)) face(o[r][c], i[r][c], o[r][c + 1], i[r][c + 1], 0.3);
        if (!isWindow(r + 1, c)) face(i[r + 1][c], o[r + 1][c], i[r + 1][c + 1], o[r + 1][c + 1], 0.3);
        if (!isWindow(r, c - 1)) face(i[r][c], o[r][c], i[r + 1][c], o[r + 1][c], 0.3);
        if (!isWindow(r, c + 1)) face(o[r][c + 1], i[r][c + 1], o[r + 1][c + 1], i[r + 1][c + 1], 0.3);
        continue;
      }
      face(inner[r][c], inner[r][c + 1], inner[r + 1][c], inner[r + 1][c + 1], dark);
      face(outer[r][c + 1], outer[r][c], outer[r + 1][c + 1], outer[r + 1][c], 0);
    }
  }
  for (let c = 0; c < cols - 1; c++) {
    const end = rows - 1;
    face(outer[0][c], outer[0][c + 1], inner[0][c], inner[0][c + 1], 0.15);
    face(inner[end][c], inner[end][c + 1], outer[end][c], outer[end][c + 1], 0.15);
  }

  const geo = new THREE.BufferGeometry();
  const count = positions.length / 3;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(new Float32Array(count * 2).fill(-1.2).map((v, i) => (i % 2 ? 0 : v)), 2));
  geo.setAttribute('aGeoMeta', new THREE.Float32BufferAttribute(meta, 3));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}
