import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type { CanyonPath } from './CanyonPath';
import { GALLERY_FIRST, GALLERY_OPENING, GALLERY_PITCH } from './RunLayout';
import type { RoofStyle, RoofZone } from './RunLayout';
import { TUNNEL_DARKNESS } from './CanyonTerrainKernel';

/**
 * A point of a roof's cross-section. `w` is metres past the trail's edge on that side (- = over the trail),
 * or for the roof a share of the trail's width; `y` is metres above the ledge.
 */
interface ProfilePoint {
  side: 'gorge' | 'roof' | 'cliff';
  w: number;
  y: number;
}

const gorge = (w: number, y: number): ProfilePoint => ({ side: 'gorge', w, y });
const roof = (w: number, y: number): ProfilePoint => ({ side: 'roof', w, y });
const cliff = (w: number, y: number): ProfilePoint => ({ side: 'cliff', w, y });

interface RoofShape {
  /** Skins of the shell, from below the gorge-side ledge up, over, and into the cliff. Same length. */
  inner: readonly ProfilePoint[];
  outer: readonly ProfilePoint[];
  rowStep: number;
  /** Holes: how far apart, how long, and which quads of the profile they take out (`to` exclusive). */
  holes: { every: number; length: number; from: number; to: number; arched: boolean };
  /** How far rock noise may push the inner skin away from the rider. */
  roughness: number;
}

const SHAPES: Record<RoofStyle, RoofShape> = {
  tunnel: {
    inner: [
      gorge(0.1, -2.5), gorge(-0.15, -0.2), gorge(-0.1, 0.7), gorge(0.05, 1.5), gorge(0.1, 2.6), gorge(0, 3.6),
      gorge(-0.4, 4.7), gorge(-1.3, 5.7), roof(-0.45, 6.7), roof(0, 7.1), roof(0.5, 6.9), cliff(0.2, 6.3), cliff(5.6, 6.1),
    ],
    outer: [
      gorge(0.4, -11), gorge(1.5, -5.5), gorge(2.4, -1.2), gorge(2.6, 1.2), gorge(2.6, 3.4), gorge(2.5, 5.6),
      gorge(1.9, 7.8), gorge(0.4, 9.6), roof(-0.5, 10.9), roof(0, 12.1), roof(0.5, 13.6), cliff(0.6, 15.2), cliff(11.5, 17.5),
    ],
    rowStep: 1.6,
    holes: { every: 27, length: 7, from: 2, to: 6, arched: false },
    roughness: 1,
  },
  // Tall & wide, with the sky showing through a hole here and there
  cave: {
    inner: [
      gorge(0.3, -2.5), gorge(0.1, -0.2), gorge(0.4, 0.9), gorge(1, 2.4), gorge(1.4, 4.6), gorge(1.2, 7),
      gorge(0.2, 9.4), gorge(-2, 11.6), roof(-0.32, 13.2), roof(0, 14.2), roof(0.4, 13.4), cliff(0.4, 11.4), cliff(8, 10.8),
    ],
    outer: [
      gorge(0.6, -14), gorge(2.6, -6.5), gorge(4.2, -1.2), gorge(4.8, 1.6), gorge(5, 5), gorge(4.8, 8.6),
      gorge(4, 12), gorge(2, 15), roof(-0.5, 17.2), roof(0, 18.8), roof(0.5, 20.4), cliff(0.6, 22.4), cliff(12.5, 25),
    ],
    rowStep: 1.8,
    holes: { every: 38, length: 7.5, from: 7, to: 10, arched: false },
    roughness: 2.1,
  },
  // A roof on pillars, open to the gorge from the ledge up
  gallery: {
    inner: [
      gorge(0.15, -2.5), gorge(0.12, -0.25), gorge(0.2, 0.9), gorge(0.25, 2), gorge(0.25, 3.1), gorge(0.1, 4.2),
      gorge(-0.35, 5.2), gorge(-1.4, 6.2), roof(-0.42, 7), roof(0, 7.4), roof(0.5, 7.3), cliff(0.2, 6.8), cliff(5.8, 6.6),
    ],
    outer: [
      gorge(0.4, -10), gorge(1.2, -4.5), gorge(1.75, -1.1), gorge(1.85, 1.2), gorge(1.85, 3.1), gorge(1.9, 5),
      gorge(1.95, 6.8), gorge(1.2, 8.6), roof(-0.5, 10.2), roof(0, 11.6), roof(0.5, 13.2), cliff(0.6, 15), cliff(11.5, 17.5),
    ],
    rowStep: 0.95,
    holes: { every: GALLERY_PITCH, length: GALLERY_OPENING, from: 1, to: 7, arched: true },
    roughness: 0.55,
  },
  // Self-contained 360-deg bored cliff tunnel (thick outer rock collar completely overlaps & seals carved cliff portal apertures!)
  bore: {
    inner: [
      gorge(0.2, -2.5), gorge(0.0, 0.0), gorge(0.1, 1.2), gorge(0.25, 2.5), gorge(0.15, 3.8), gorge(-0.2, 5.1),
      gorge(-0.9, 6.2), roof(-0.4, 7.1), roof(0, 7.5), roof(0.4, 7.1), cliff(-0.4, 5.8), cliff(0.25, 2.6), cliff(0.1, -2.5),
    ],
    outer: [
      gorge(5.2, -8.5), gorge(6.2, -2.2), gorge(6.8, 1.8), gorge(7.0, 5.2), gorge(6.2, 9.2), gorge(4.6, 12.6),
      gorge(2.2, 15.2), roof(-0.5, 16.8), roof(0, 17.8), roof(0.5, 16.8), cliff(4.8, 13.6), cliff(6.8, 5.4), cliff(6.0, -8.5),
    ],
    rowStep: 1.8,
    holes: { every: 9999, length: 0, from: 0, to: 0, arched: false },
    roughness: 0.85,
  },
  // Self-contained bored tunnel with wide arched cliffside windows looking out over the canyon!
  bore_gallery: {
    inner: [
      gorge(0.2, -2.5), gorge(0.0, 0.0), gorge(0.15, 1.2), gorge(0.25, 2.5), gorge(0.2, 3.8), gorge(-0.15, 5.1),
      gorge(-0.9, 6.2), roof(-0.4, 7.1), roof(0, 7.5), roof(0.4, 7.1), cliff(-0.4, 5.8), cliff(0.25, 2.6), cliff(0.1, -2.5),
    ],
    outer: [
      gorge(2.8, -8.0), gorge(2.8, -1.6), gorge(2.8, 1.5), gorge(2.9, 4.2), gorge(2.8, 7.2), gorge(2.4, 11.4),
      gorge(1.6, 14.4), roof(-0.5, 16.4), roof(0, 17.4), roof(0.5, 16.4), cliff(4.8, 13.4), cliff(6.6, 5.2), cliff(5.8, -8.0),
    ],
    rowStep: 1.4,
    holes: { every: 14.5, length: 8.6, from: 1, to: 6, arched: true },
    roughness: 0.7,
  },
  // Colossal ancient Moria-like vaulted mountain halls: towering dressed walls, high corbelled vault & narrow ceiling fissures
  hall: {
    inner: [
      gorge(0.35, -3.0), gorge(0.35, -0.2), gorge(0.35, 3.5), gorge(0.35, 8.2), gorge(0.35, 13.4), gorge(0.1, 16.2),
      gorge(-0.9, 18.8), gorge(-2.5, 20.8), roof(-0.35, 22.2), roof(0, 22.8), roof(0.35, 22.2), cliff(0.4, 19.8), cliff(8.5, 19.2),
    ],
    outer: [
      gorge(1.2, -16), gorge(3.4, -7.5), gorge(5.2, -1.0), gorge(5.8, 4.5), gorge(5.8, 10.5), gorge(5.2, 16.0),
      gorge(4.2, 20.5), gorge(2.2, 24.5), roof(-0.5, 26.8), roof(0, 28.0), roof(0.5, 29.2), cliff(0.8, 30.8), cliff(13.5, 32.5),
    ],
    rowStep: 2.0,
    holes: { every: 56, length: 7.5, from: 8, to: 10, arched: false },
    roughness: 0.42,
  },
  // Sinuous Antelope-style slot canyon: tall sculpted opposing sandstone walls pinching to a narrow continuous sky slit
  slot: {
    inner: [
      gorge(0.25, -2.5), gorge(0.2, -0.1), gorge(0.25, 1.8), gorge(0.45, 4.2), gorge(0.15, 7.2), gorge(-0.45, 10.6),
      gorge(-1.25, 14.2), gorge(-1.95, 17.8), roof(-0.16, 18.4), roof(0.16, 18.4), cliff(-1.2, 17.2), cliff(0.4, 14.4), cliff(8.5, 13.2),
    ],
    outer: [
      gorge(0.9, -13), gorge(2.5, -5.5), gorge(3.8, -0.8), gorge(4.2, 2.8), gorge(4.4, 6.8), gorge(4.0, 11.0),
      gorge(3.2, 15.2), gorge(1.8, 19.2), roof(-0.22, 20.8), roof(0.22, 20.8), cliff(-0.4, 20.2), cliff(2.2, 19.4), cliff(12.5, 22.0),
    ],
    rowStep: 1.5,
    holes: { every: 99999, length: 99999, from: 8, to: 9, arched: false },
    roughness: 1.45,
  },
};

/** Where the holes in a roof start, relative to the roof's own start (m). */
function holeOffsets(path: CanyonPath, zone: RoofZone): number[] {
  if (zone.style === 'slot') return [0];
  const { holes } = SHAPES[zone.style];
  const rng = new SeededRandom(`${path.seed}-tunnel-${Math.round(zone.sStart)}`);
  const first = zone.style === 'gallery' ? GALLERY_FIRST : zone.style === 'hall' ? 36 : rng.range(16, 22);
  const tail = zone.style === 'gallery' ? GALLERY_FIRST : 12;
  const offsets: number[] = [];
  for (let at = first; at + holes.length < zone.sEnd - zone.sStart - tail; at += holes.every) offsets.push(at);
  return offsets;
}

/** Middle of each hole along the trail, for hanging targets in and shining light through. */
export function roofHoles(path: CanyonPath, zone: RoofZone): number[] {
  return holeOffsets(path, zone).map((at) => zone.sStart + at + SHAPES[zone.style].holes.length / 2);
}

/** A shell of rock over the trail, leaning out from the cliff. */
export function buildRoofGeometry(path: CanyonPath, zone: RoofZone): THREE.BufferGeometry {
  const shape = SHAPES[zone.style];
  const branch = zone.branch ?? 'main';
  const isBore = zone.style === 'bore' || zone.style === 'bore_gallery';
  const { holes, roughness } = shape;
  const span = zone.sEnd - zone.sStart;
  const rows = Math.ceil(span / shape.rowStep) + 1;
  const step = span / (rows - 1);
  const cols = shape.inner.length;
  const offsets = holeOffsets(path, zone);
  const { noise } = path;
  // Use one consistent wallSide for the entire roof shell so ragged portal mouths overlapping a bridge/bore
  // (where ps.wallSide === 0) NEVER flip from +1 to -1 and twist a solid rock curtain across the road!
  const midS = (zone.sStart + zone.sEnd) / 2;
  const zoneWall = path.samplePath(midS, branch).wallSide || path.samplePath(midS, 'main').wallSide || -1;

  const isHole = (row: number, col: number) => {
    if (holes.length <= 0 || col < holes.from || col >= holes.to || row < 0 || row >= rows - 1) return false;
    const at = (row + 0.5) * step;
    const start = offsets.find((o) => at >= o && at < o + holes.length);
    if (start === undefined) return false;
    if (!holes.arched) return true;
    // Openings narrow toward the top, so the pillars spread into the roof
    const fromMiddle = Math.abs(((at - start) / holes.length) * 2 - 1);
    return col < holes.to - Math.round(3.2 * fromMiddle ** 4);
  };

  const positions: number[] = [];
  const meta: number[] = [];
  const point = (profile: readonly ProfilePoint[], row: number, col: number): THREE.Vector3 => {
    // The mouths are ragged: each strand of rock extends outward cleanly (extra flare on bore portals seals terrain seam!)
    const atEnd = row === 0 ? -1 : row === rows - 1 ? 1 : 0;
    const isAltBore = isBore && branch === 'alt';
    const ragBase = isBore ? (isAltBore ? 2.2 : 4.4) : 1.2;
    const rag = Math.max(0.15, ragBase + 1.1 * noise.noise2D(col * 0.9, zone.sStart * 0.1 + atEnd));
    const s = zone.sStart + row * step + atEnd * rag;
    const ps = path.samplePath(s, branch);
    const wall = zoneWall;
    const { side, w, y } = profile[col];
    const outer = profile === shape.outer;
    // On closed underground 'bore' tunnels, keep the massive rock collar strictly near the portal mouths so tight
    // 180-deg corkscrew hairpins never self-intersect their own outer shell deep inside the mountain!
    const distFromMouth = Math.min(Math.max(0, s - zone.sStart), Math.max(0, zone.sEnd - s));
    const mouthBlend =
      zone.style === 'bore'
        ? 1.0 - THREE.MathUtils.smoothstep(distFromMouth, isAltBore ? 10.0 : 2.5, isAltBore ? 26.0 : 11.0)
        : 1.0;
    const isRoadFacingAlt = isAltBore && side === 'gorge';
    // On alt-branch portals (13.8m left of main), keep the road-facing collar thick enough (~3.9m) to completely
    // seal the carved cliff aperture with zero sky cracks while remaining strictly clear of the main riding lane!
    const effW =
      outer && zone.style === 'bore'
        ? isRoadFacingAlt
          ? Math.min(w, 3.2) * (0.45 + 0.55 * mouthBlend)
          : w * (0.28 + 0.72 * mouthBlend)
        : w;
    const effY =
      outer && zone.style === 'bore'
        ? y > 9.0
          ? 9.0 + (y - 9.0) * mouthBlend
          : y < -3.0
            ? -3.0 + (y + 3.0) * mouthBlend
            : y
        : y;
    const endCollarBoost =
      isBore && outer && (row <= 2 || row >= rows - 3) ? (isRoadFacingAlt ? 0.65 : 2.6) : 0;
    const endRoofBoost = isBore && outer && y > 4 && (row <= 2 || row >= rows - 3) ? (isAltBore ? 3.2 : 2.8) : 0;
    const cliffPad = isBore ? 0.1 : 1.2;
    const across =
      side === 'gorge'
        ? -(ps.halfWidth + effW + endCollarBoost)
        : side === 'cliff'
          ? ps.halfWidth + cliffPad + effW + endCollarBoost
          : ps.halfWidth * 2 * effW;
    // Rock noise only ever pushes away from the space the rider needs
    const rough = noise.fbm2D(s * 0.16 + (outer ? 40 : 0), col * 0.55 + zone.sStart, 3);
    const chunk = Math.abs(noise.noise2D(s * 0.42, col * 1.3 + (outer ? 9 : 0)));
    const pushScale = outer && zone.style === 'bore' ? (isRoadFacingAlt ? 0.25 : 0.35 + 0.65 * mouthBlend) : 1.0;
    const push = outer
      ? (rough * 2.8 * Math.min(1, roughness + 0.2) + chunk * 1.5) * pushScale
      : Math.max(0, rough * 0.7 + chunk * 0.5) * roughness;
    const sideways =
      side === 'gorge'
        ? -push
        : side === 'cliff'
          ? push * 0.4
          : zone.style === 'slot'
            ? Math.sign(effW) * Math.max(0, push) * (outer ? 0.35 : 0.45)
            : 0;
    const upward = effY > 4 ? push * 0.9 + endRoofBoost : 0;
    const d = (across + sideways) * wall;
    return new THREE.Vector3(ps.trailPos.x + ps.right2D.x * d, ps.ledgeY + effY + upward, ps.trailPos.z + ps.right2D.z * d);
  };

  // Unshared vertices keep the rock faceted, like the cliffs around it; smooth shadow darkness proportionally instead of binary jump
  const triangle = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, dark: number) => {
    const sunDark = Math.min(0.86, dark * 1.15);
    for (const p of [a, b, c]) {
      positions.push(p.x, p.y, p.z);
      meta.push(0, sunDark, dark);
    }
  };
  // Quads are wound for a cliff on the rider's left; mirror them when it is on the right
  const mirrored = zoneWall === 1;
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, dark: number) => {
    const [p, q] = mirrored ? [c, b] : [b, c];
    triangle(a, p, q, dark);
    triangle(p, d, q, dark);
  };

  const inner = Array.from({ length: rows }, (_, r) => shape.inner.map((_p, c) => point(shape.inner, r, c)));
  const outer = Array.from({ length: rows }, (_, r) => shape.outer.map((_p, c) => point(shape.outer, r, c)));

  for (let r = 0; r < rows - 1; r++) {
    const dark = TUNNEL_DARKNESS * path.tunnelCover(zone.sStart + (r + 0.5) * step, branch);
    for (let c = 0; c < cols - 1; c++) {
      if (isHole(r, c)) {
        // Edges of the opening: join the inner & outer skins wherever the neighbour is solid
        const i = inner;
        const o = outer;
        if (r > 0 && !isHole(r - 1, c)) face(o[r][c], i[r][c], o[r][c + 1], i[r][c + 1], 0.3);
        if (r < rows - 2 && !isHole(r + 1, c)) face(i[r + 1][c], o[r + 1][c], i[r + 1][c + 1], o[r + 1][c + 1], 0.3);
        if (!isHole(r, c - 1)) face(i[r][c], o[r][c], i[r + 1][c], o[r + 1][c], 0.3);
        if (!isHole(r, c + 1)) face(o[r][c + 1], i[r][c + 1], o[r + 1][c + 1], i[r + 1][c + 1], 0.3);
        continue;
      }
      face(inner[r][c], inner[r][c + 1], inner[r + 1][c], inner[r + 1][c + 1], dark);
      face(outer[r][c + 1], outer[r][c], outer[r + 1][c + 1], outer[r + 1][c], 0);
    }
  }
  for (let c = 0; c < cols - 1; c++) {
    const end = rows - 1;
    if (!isHole(0, c)) face(outer[0][c], outer[0][c + 1], inner[0][c], inner[0][c + 1], 0.15);
    if (!isHole(end - 1, c)) face(inner[end][c], inner[end][c + 1], outer[end][c], outer[end][c + 1], 0.15);
  }

  if (zone.style === 'cave') {
    const isOpen = (s: number) => isHole(Math.floor((s - zone.sStart) / step), holes.from);
    addDripstone(path, zone, isOpen, (tip, ring, dark) => {
      for (let k = 0; k < ring.length; k++) triangle(ring[k], ring[(k + 1) % ring.length], tip, dark);
    });
  }

  const geo = new THREE.BufferGeometry();
  const count = positions.length / 3;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  // Not trail: far off to the side, with no dirt on it
  const trailInfo = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) trailInfo[i * 2] = -1.2;
  geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trailInfo, 2));
  geo.setAttribute('aGeoMeta', new THREE.Float32BufferAttribute(meta, 3));
  // Zero outdoor bounce magnitude on tunnel/cave shells so interior ceilings don't glow terracotta orange
  const bounce = new Int8Array(count * 4);
  for (let i = 0; i < count; i++) bounce[i * 4 + 3] = -127;
  geo.setAttribute('aBounce', new THREE.BufferAttribute(bounce, 4, true));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Self-contained rideable rock/dirt roadbed slab for 360-deg bored cliff tunnels ('bore' / 'bore_gallery').
 * Matches `ps.ledgeY + path.trailShape(s, d)` 1:1 so banked underground 180-deg hairpins & central-mesa
 * shortcuts stay solid and visible even when Top/Side camera hides the overhead rock roof.
 */
export function buildBoreFloorGeometry(path: CanyonPath, zone: RoofZone): THREE.BufferGeometry {
  const branch = zone.branch ?? 'main';
  const s0 = zone.sStart - 6.0;
  const s1 = zone.sEnd + 6.0;
  const rows = Math.max(12, Math.ceil((s1 - s0) / 1.8) + 1);
  const cols = 9;
  const positions = new Float32Array(rows * cols * 3);
  const trailInfos = new Float32Array(rows * cols * 2);
  const geoMetas = new Float32Array(rows * cols * 3);
  const bounce = new Int8Array(rows * cols * 4);
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const u = r / (rows - 1);
    const s = s0 + u * (s1 - s0);
    const ps = path.samplePath(s, branch);
    const hw = ps.halfWidth + 1.6;
    const dark = TUNNEL_DARKNESS * path.tunnelCover(s, branch);
    // Smoothly tuck the exterior portal apron extensions just below the terrain shelf to prevent z-fighting
    // while keeping the interior [zone.sStart..zone.sEnd] roadbed exact 1:1 with physics elevation.
    const outStart = Math.max(0, Math.min(1, (zone.sStart - s) / 6.0));
    const outEnd = Math.max(0, Math.min(1, (s - zone.sEnd) / 6.0));
    const endTuck = -0.18 * Math.max(outStart, outEnd);

    for (let c = 0; c < cols; c++) {
      const f = c / (cols - 1);
      const latNorm = f * 2 - 1;
      const d = latNorm * hw;
      const shapeY = branch === 'main' ? path.trailShape(s, d) : 0;
      const skirtDrop = c === 0 || c === cols - 1 ? -4.5 : endTuck;
      const wx = ps.trailPos.x + ps.right2D.x * d;
      const wz = ps.trailPos.z + ps.right2D.z * d;
      const wy = ps.ledgeY + shapeY + skirtDrop;
      const idx = r * cols + c;
      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = wy;
      positions[idx * 3 + 2] = wz;
      trailInfos[idx * 2] = latNorm;
      trailInfos[idx * 2 + 1] = c === 0 || c === cols - 1 ? 0.0 : 0.92;
      geoMetas[idx * 3] = 0;
      geoMetas[idx * 3 + 1] = Math.min(0.84, dark * 1.05);
      geoMetas[idx * 3 + 2] = dark * 0.92;
      bounce[idx * 4 + 3] = -127;
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trailInfos, 2));
  geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(geoMetas, 3));
  geo.setAttribute('aBounce', new THREE.BufferAttribute(bounce, 4, true));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Stalactites all over the roof, and stalagmites along both walls where nobody rides. */
function addDripstone(
  path: CanyonPath,
  zone: RoofZone,
  isOpen: (s: number) => boolean,
  addCone: (tip: THREE.Vector3, ring: THREE.Vector3[], dark: number) => void
): void {
  const rng = new SeededRandom(`${path.seed}-dripstone-${Math.round(zone.sStart)}`);
  const cone = (s: number, d: number, baseY: number, length: number, radius: number) => {
    const ps = path.samplePath(s, 'main');
    const dark = TUNNEL_DARKNESS * path.tunnelCover(s);
    const centre = path.toWorld(s, d, ps.ledgeY + baseY);
    const tip = centre.clone().add(new THREE.Vector3(rng.range(-0.12, 0.12) * length, length, rng.range(-0.12, 0.12) * length));
    const up = length > 0;
    const ring = Array.from({ length: 7 }, (_, k) => {
      const angle = ((up ? -k : k) / 7) * Math.PI * 2;
      const r = radius * rng.range(0.75, 1.2);
      return new THREE.Vector3(centre.x + Math.cos(angle) * r, centre.y, centre.z + Math.sin(angle) * r);
    });
    addCone(tip, ring, dark);
  };

  for (let s = zone.sStart + 5; s < zone.sEnd - 5; s += rng.range(0.7, 1.5)) {
    const { halfWidth } = path.samplePath(s, 'main');
    if (!isOpen(s)) {
      const u = rng.range(-0.8, 0.8);
      // Rooted above the ceiling so no gap shows; tips stay well clear of the biggest jump
      cone(s, u * halfWidth, 15 - Math.abs(u) * 2.2, -rng.range(3.2, 7), rng.range(0.28, 0.62));
    }
    if (rng.chance(0.45)) {
      const side = rng.pick([-1, 1] as const);
      cone(s, side * (halfWidth + rng.range(0.3, 0.85)), -0.4, rng.range(1.2, 3.6), rng.range(0.3, 0.6));
    }
  }
}
