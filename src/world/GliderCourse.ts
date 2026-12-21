import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import type { CanyonPath } from './CanyonPath';
import type { WorldObstacleIndex } from './WorldObstacles';

/** A river gate is laid only where the glide line runs at most this far above the water (m). */
const RIVER_GATE_MAX_GUIDE_HEIGHT = 110;
/** Most a gate sits above the ring before it (m); closer gates get 0.2 m per metre between them. */
const MAX_RING_CLIMB = 22;
/** Open air a ring needs ahead of and behind its hoop (m). */
const RING_APPROACH_CLEAR = 20;
/** Rays across a hoop's disc when probing it: 7.5 deg apart, so a 2 m spire inside a 13 m boost hoop is not missed. */
const HOOP_PROBE_RAYS = 48;
/** Where a ring blocked by a structure is tried next: sideways across the gorge first, then a little higher (m). */
const RING_NUDGES: readonly (readonly [number, number])[] = [
  [-6, 0], [6, 0], [-12, 0], [12, 0], [-18, 0], [18, 0], [0, 6], [-8, 6], [8, 6], [0, 12], [-12, 12], [12, 12],
];

export interface GliderRingDef {
  id: number;
  s: number;
  position: THREE.Vector3;
  forward: THREE.Vector3;
  radius: number;
  kind: 'sky' | 'river' | 'under_bridge' | 'finish' | 'boost' | 'slalom';
  /** Gates of one slalom ribbon share an id; the ribbon pays out when all are threaded. */
  ribbonId?: number;
  passed: boolean;
  /** Set by the flight model once the glider has flown past without threading it. */
  missed?: boolean;
  /** World-space distance from bridge deck if kind === 'under_bridge'. */
  bridgeStyle?: 'rope_suspension' | 'rock_arch';
}

export interface GliderThermalDef {
  id: number;
  s: number;
  x: number;
  z: number;
  baseY: number;
  topY: number;
  radius: number;
  strength: number; // vertical updraft m/s^2 boost
  phase: number;
}

const THERMAL_VERT = /* glsl */ `
uniform float uTime;
uniform float uPhase;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vToCam;
void main() {
  vUv = uv;
  float h = uv.y;
  float flare = mix(0.78, 1.38, h);
  float swirl = uTime * 1.4 + uPhase + h * 4.5;
  float swayX = sin(swirl) * 1.25 * h;
  float swayZ = cos(swirl * 0.85) * 1.25 * h;
  vec3 pos = vec3(position.x * flare + swayX, position.y, position.z * flare + swayZ);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vToCam = cameraPosition - wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const THERMAL_FRAG = /* glsl */ `
uniform float uTime;
uniform float uPhase;
uniform vec3 uColorWarm;
uniform vec3 uColorCool;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vToCam;

void main() {
  // Double helical rising air ribbons + sparkling thermal rings
  float scroll = uTime * 1.15 + uPhase;
  float helix1 = sin((vUv.x * 6.28318 * 3.0) + (vUv.y * 16.0) - scroll * 5.2);
  float helix2 = sin((vUv.x * 6.28318 * 5.0) - (vUv.y * 10.0) - scroll * 3.6);
  float band = smoothstep(0.28, 0.92, helix1 * 0.65 + helix2 * 0.35);
  float rings = smoothstep(0.72, 0.98, sin(vUv.y * 34.0 - scroll * 7.0));
  float fresnel = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vToCam))), 1.35);
  float coreFade = pow(abs(dot(normalize(vNormalW), normalize(vToCam))), 0.65);
  float vertFade = smoothstep(0.0, 0.10, vUv.y) * (1.0 - smoothstep(0.78, 1.0, vUv.y));
  float alpha = (band * coreFade * 0.30 + rings * 0.22 + fresnel * 0.14) * vertFade;
  if (alpha < 0.015) discard;
  vec3 col = mix(uColorWarm, uColorCool, clamp(vUv.y * 0.75 + rings * 0.35, 0.0, 1.0));
  gl_FragColor = vec4(col * 1.15, clamp(alpha, 0.0, 0.48));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface GliderCourseRig {
  group: THREE.Group;
  rings: GliderRingDef[];
  thermals: GliderThermalDef[];
  launchOrigin: THREE.Vector3;
  launchForward: THREE.Vector3;
  markRingPassed: (ringId: number) => void;
  reset: () => void;
  update: (time: number, playerS: number) => void;
  dispose: () => void;
}

/** True when a ray from `origin` along unit `dir` meets something solid within `maxDist` (the glider's own colliders). */
export type GliderRayBlocked = (origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, s: number) => boolean;

export const gliderRayBlocked =
  (obstacles: Pick<WorldObstacleIndex, 'castRay'>): GliderRayBlocked =>
  (origin, dir, maxDist, s) =>
    obstacles.castRay(origin, dir, maxDist, s) !== null;

export function buildGliderCourse(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  rayBlocked?: GliderRayBlocked
): GliderCourseRig {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const rng = new SeededRandom(`${path.seed}-glider-course-v1`);
  const rings: GliderRingDef[] = [];
  const thermals: GliderThermalDef[] = [];

  // 1. Launch point & timber overlook deck high on the upper rim overlooking the gorge
  const startS = 16;
  const dwStart = path.sampleDualWall(startS);
  const psStart = path.samplePath(startS, 'main');
  const startGorgeMid = new THREE.Vector3().addVectors(dwStart.leftPos, dwStart.rightPos).multiplyScalar(0.5);
  const launchOrigin = new THREE.Vector3(
    psStart.trailPos.x * 0.25 + startGorgeMid.x * 0.75,
    Math.max(dwStart.leftY, dwStart.rightY) + 16,
    psStart.trailPos.z * 0.25 + startGorgeMid.z * 0.75
  );
  const dwAhead = path.sampleDualWall(startS + 120);
  const aheadMid = new THREE.Vector3().addVectors(dwAhead.leftPos, dwAhead.rightPos).multiplyScalar(0.5);
  const launchForward = new THREE.Vector3(
    aheadMid.x - launchOrigin.x,
    0,
    aheadMid.z - launchOrigin.z
  ).normalize();

  // Build weathered timber cliffside launch ramp directly beneath the initial glider poise
  const deckGroup = new THREE.Group();
  deckGroup.position.set(launchOrigin.x, launchOrigin.y - 2.35, launchOrigin.z);
  deckGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), launchForward);
  const woodMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x6f4a2e,
      roughness: 0.86,
      metalness: 0.04,
    })
  );
  applyCanyonAerialHaze(woodMat, uniforms);
  const deckPlank = new THREE.Mesh(track(new THREE.BoxGeometry(7.2, 0.38, 12.5)), woodMat);
  deckPlank.receiveShadow = true;
  deckPlank.castShadow = true;
  deckPlank.userData.nonBlocking = true;
  deckGroup.add(deckPlank);

  // The deck hangs in mid-gorge, 85-460 m from either bench and 500 m above the river, so no trestle can stand under it
  // (legs ended in thin air). It is reached by a railed catwalk from the nearer bench, with cross-braces under the deck.
  const beamOf = (len: number, w: number, h: number) => track(new THREE.BoxGeometry(w, h, len));
  const nearLeft =
    dwStart.leftPos.distanceToSquared(launchOrigin) < dwStart.rightPos.distanceToSquared(launchOrigin);
  const deckInv = deckGroup.quaternion.clone().invert();
  const toDeckLocal = (x: number, y: number, z: number) =>
    new THREE.Vector3(x, y, z).sub(deckGroup.position).applyQuaternion(deckInv);
  const addBeam = (geo: THREE.BufferGeometry, from: THREE.Vector3, to: THREE.Vector3) => {
    const m = new THREE.Mesh(geo, woodMat);
    m.position.copy(from).add(to).multiplyScalar(0.5);
    m.lookAt(to);
    m.userData.nonBlocking = true;
    m.castShadow = true;
    deckGroup.add(m);
    return m;
  };
  const anchor = toDeckLocal(
    nearLeft ? dwStart.leftPos.x : dwStart.rightPos.x,
    (nearLeft ? dwStart.leftY : dwStart.rightY) + 0.2,
    nearLeft ? dwStart.leftPos.z : dwStart.rightPos.z
  );
  const wallLocal = new THREE.Vector3(anchor.x, 0, anchor.z).normalize();
  const walkStart = wallLocal.clone().multiplyScalar(3.4).setY(-0.05);
  const walkLen = walkStart.distanceTo(anchor);
  addBeam(beamOf(walkLen, 2.4, 0.3), walkStart, anchor).receiveShadow = true;
  const walkSide = new THREE.Vector3(-wallLocal.z, 0, wallLocal.x);
  const postGeo = beamOf(1.1, 0.12, 0.12);
  const posts = track(new THREE.InstancedMesh(postGeo, woodMat, 2 * (Math.floor(walkLen / 6) + 1)));
  const postM = new THREE.Matrix4();
  const postQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI * 0.5);
  const postP = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  let postCount = 0;
  for (const side of [-1, 1]) {
    const off = walkSide.clone().multiplyScalar(side * 1.15);
    addBeam(beamOf(walkLen, 0.1, 0.1), walkStart.clone().add(off).setY(walkStart.y + 1.05), anchor.clone().add(off).setY(anchor.y + 1.05));
    for (let d = 0; d <= walkLen; d += 6) {
      postP.lerpVectors(walkStart, anchor, d / walkLen).add(off);
      postP.y += 0.55;
      posts.setMatrixAt(postCount++, postM.compose(postP, postQ, one));
    }
  }
  posts.count = postCount;
  posts.userData.nonBlocking = true;
  deckGroup.add(posts);
  // Cross-bracing under the deck
  for (const z of [-5.6, 0, 5.6]) addBeam(beamOf(7.4, 0.3, 0.3), new THREE.Vector3(-3.6, -0.5, z), new THREE.Vector3(3.6, -0.5, z));
  for (const x of [-3.2, 3.2]) {
    addBeam(beamOf(12.8, 0.3, 0.3), new THREE.Vector3(x, -0.5, -6.2), new THREE.Vector3(x, -0.5, 6.2));
    addBeam(beamOf(13.2, 0.2, 0.2), new THREE.Vector3(x, -0.5, -5.6), new THREE.Vector3(-x, -0.5, 5.6));
  }

  const pennantMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xe65322,
      emissive: 0x5c1a06,
      emissiveIntensity: 0.45,
      roughness: 0.65,
      side: THREE.DoubleSide,
    })
  );
  const poleGeo = track(new THREE.CylinderGeometry(0.08, 0.1, 4.4, 6));
  const flagGeo = track(new THREE.ConeGeometry(0.45, 2.2, 6).rotateX(-Math.PI * 0.5));
  const launchFlags: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const pole = new THREE.Mesh(poleGeo, woodMat);
    pole.position.set(side * 3.35, 2.1, -5.6);
    pole.userData.nonBlocking = true;
    deckGroup.add(pole);
    const flag = new THREE.Mesh(flagGeo, pennantMat);
    flag.position.set(side * 3.35, 3.85, -6.7);
    flag.userData.nonBlocking = true;
    deckGroup.add(flag);
    launchFlags.push(flag);
  }
  group.add(deckGroup);

  // Helper to compute safe gorge centerline & flyable width at arc length s
  const gorgeAt = (s: number) => {
    const dw = path.sampleDualWall(s);
    const dwNext = path.sampleDualWall(Math.min(path.canyonLength, s + 18));
    const mid = new THREE.Vector3().addVectors(dw.leftPos, dw.rightPos).multiplyScalar(0.5);
    const midNext = new THREE.Vector3().addVectors(dwNext.leftPos, dwNext.rightPos).multiplyScalar(0.5);
    const fwd = new THREE.Vector3(midNext.x - mid.x, 0, midNext.z - mid.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    else fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const wallSpan = Math.hypot(dw.rightPos.x - dw.leftPos.x, dw.rightPos.z - dw.leftPos.z);
    const ledgeAvgY = (dw.leftY + dw.rightY) * 0.5;
    return { dw, mid, fwd, right, wallSpan, ledgeAvgY };
  };

  // 2. Plan Sky Rings (including guaranteed Under-Bridge bonus rings!)
  let nextRingId = 1;
  const usedRingS: number[] = [];

  for (const br of path.bridges) {
    if (br.branch !== 'main') continue;
    const midS = (br.sStart + br.sEnd) * 0.5;
    const psBr = path.samplePath(midS, 'main');
    const g = gorgeAt(midS);
    const bridgeDeckY = psBr.ledgeY + br.midVerticalOffset;
    const clearance = bridgeDeckY - g.dw.riverY;
    if (clearance >= 24) {
      // At least 13 m under the deck, or the 10.5 m hoop's crown touched the underside of low bridges
      const ringY = Math.max(g.dw.riverY + 11.5, bridgeDeckY - Math.max(13, Math.min(18, clearance * 0.36)));
      rings.push({
        id: nextRingId++,
        s: midS,
        position: new THREE.Vector3(psBr.trailPos.x, ringY, psBr.trailPos.z),
        forward: g.fwd.clone(),
        radius: 10.5,
        kind: 'under_bridge',
        passed: false,
        bridgeStyle: br.style,
      });
      usedRingS.push(midS);
    }
  }

  const finishS = path.totalLength - 42;
  const ringSpacing = 175;
  type Gorge = ReturnType<typeof gorgeAt>;
  const glideGuideAt = (g: Gorge, at: number) =>
    THREE.MathUtils.lerp(launchOrigin.y - 24, g.dw.riverY + 42, Math.pow(at / Math.max(1, finishS), 0.92));
  for (let s = 140; s < finishS - 110; s += ringSpacing) {
    const jitterS = s + rng.range(-26, 26);
    if (usedRingS.some((us) => Math.abs(us - jitterS) < 88)) continue;

    const g = gorgeAt(jitterS);
    const frac = jitterS / Math.max(1, finishS);
    // Natural glide envelope dropping gradually from upper rim down toward canyon mouth
    const glideGuideY = glideGuideAt(g, jitterS);
    const maxLat = Math.max(4, Math.min(22, g.wallSpan * 0.22));
    // Keep the opening ring cleanly centered in the gorge as an inviting first gate
    const lat = s === 140 ? 0 : rng.range(-maxLat, maxLat);

    // Mix high scenic rings and thrilling river-skim gates
    // Only where the glide line already runs low: a river gate under a deep stretch asked for a 300-600 m dive into it
    // and the same climb out to the next ring. The draw stays, so the rest of the course keeps its stream.
    const isLowRiverGate = frac > 0.25 && rng.chance(0.28) && glideGuideY - g.dw.riverY < RIVER_GATE_MAX_GUIDE_HEIGHT;
    const minSafeY = g.dw.riverY + 13;
    const maxSafeY = Math.max(g.dw.leftY, g.dw.rightY) + 38;
    const targetY = isLowRiverGate
      ? g.dw.riverY + rng.range(13, 21)
      : THREE.MathUtils.clamp(glideGuideY + rng.range(-22, 26), minSafeY + 14, maxSafeY);

    // A low gate hangs over the water: the gorge narrows toward the river, so a ledge-midpoint offset put its hoop in the bank
    const pos = isLowRiverGate
      ? g.dw.riverCenter.clone().addScaledVector(g.right, THREE.MathUtils.clamp(lat * 0.25, -2, 2))
      : g.mid.clone().addScaledVector(g.right, lat);
    pos.y = targetY;

    rings.push({
      id: nextRingId++,
      s: jitterS,
      position: pos,
      forward: g.fwd.clone(),
      radius: isLowRiverGate ? 10.5 : 11.8,
      kind: isLowRiverGate ? 'river' : 'sky',
      passed: false,
    });
    usedRingS.push(jitterS);
  }

  // Variety pass on its own stream so the base course above keeps its layout. One draw per ring, whatever happens.
  const rng2 = new SeededRandom(`${path.seed}-glider-course-v2`);
  const baseRings = rings.slice().sort((a, b) => a.s - b.s);
  let nextRibbonId = 1;
  for (const r of baseRings) {
    const u = rng2.next();
    const swing = rng2.next() < 0.5 ? -1 : 1;
    if (r.kind !== 'sky' || r.s < 250 || r.s > finishS - 260) continue;
    const g = gorgeAt(r.s);
    if (u < 0.14) {
      // Slalom ribbon: five tight gates 40 m apart, alternating sides, in place of this ring
      // Earlier ribbons count too, or two ribbons would interleave their gates
      const clear = rings.every((o) => o === r || Math.abs(o.s - r.s) >= 120);
      if (!clear) continue;
      const lat = Math.max(4, Math.min(13, g.wallSpan * 0.2));
      const guide0 = glideGuideAt(g, r.s);
      const ribbonId = nextRibbonId++;
      rings.splice(rings.indexOf(r), 1);
      for (let k = 0; k < 5; k++) {
        const gs = r.s + (k - 2) * 40;
        const gk = gorgeAt(gs);
        const pos = gk.mid.clone().addScaledVector(gk.right, (k % 2 === 0 ? swing : -swing) * lat);
        pos.y = THREE.MathUtils.clamp(
          r.position.y + glideGuideAt(gk, gs) - guide0,
          gk.dw.riverY + 20,
          Math.max(gk.dw.leftY, gk.dw.rightY) + 38
        );
        rings.push({
          id: nextRingId++,
          s: gs,
          position: pos,
          forward: gk.fwd.clone(),
          radius: 6,
          kind: 'slalom',
          ribbonId,
          passed: false,
        });
      }
    } else if (u < 0.28) {
      // Jet-stream boost ring, only where the gorge runs straight so the speed is not wasted on a bend
      if (g.fwd.dot(gorgeAt(r.s + 120).fwd) > 0.985) {
        r.kind = 'boost';
        r.radius = 13;
      }
    }
  }

  // Sort rings along canyon progression and append monumental Finish Gate
  rings.sort((a, b) => a.s - b.s);
  // A glider climbs only by trading speed or finding a thermal. Under-bridge rings hang low under their deck, and a ring
  // or ribbon right after one sat up to 75 m higher, so the pilot stalled chasing it. Keep each gate within a climb a
  // glide can make from the ring before it (bridge rings stay where the bridge puts them).
  for (let i = 1; i < rings.length; i++) {
    const r = rings[i];
    if (r.kind === 'under_bridge') continue;
    const prev = rings[i - 1].position;
    const run = Math.hypot(r.position.x - prev.x, r.position.z - prev.z);
    // Gates of one ribbon are flown flared and banked hard: they only ever step down
    const sameRibbon = r.kind === 'slalom' && rings[i - 1].ribbonId === r.ribbonId;
    r.position.y = Math.min(r.position.y, prev.y + (sameRibbon ? 0 : Math.min(MAX_RING_CLIMB, run * 0.2)));
  }

  // The finish gate is probed too (it hung its 20 m hoop in rock on some seeds); it is moved but never dropped
  const gFin = gorgeAt(finishS);
  rings.push({
    id: nextRingId++,
    s: finishS,
    position: new THREE.Vector3(gFin.dw.riverCenter.x, gFin.dw.riverY + 26, gFin.dw.riverCenter.z),
    forward: gFin.fwd.clone(),
    radius: 20,
    kind: 'finish',
    passed: false,
  });

  // The plan above only knows the gorge's outline. Moria halls, chasm and bowl structures and big props stand in it too,
  // and a ring could hang inside one. Probe each hoop and its approach against the glider's colliders: slide a blocked
  // ring across the gorge or a little higher, and drop it (a whole ribbon for one of its gates) if nothing is clear.
  if (rayBlocked) {
    const side = new THREE.Vector3();
    const up = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const probe = new THREE.Vector3();
    const hoopClear = (r: GliderRingDef, at: THREE.Vector3) => {
      side.set(-r.forward.z, 0, r.forward.x).normalize();
      up.crossVectors(side, r.forward).normalize();
      for (let k = 0; k < HOOP_PROBE_RAYS; k++) {
        const a = (k / HOOP_PROBE_RAYS) * Math.PI * 2;
        dir.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
        if (rayBlocked(at, dir, r.radius + 2, r.s)) return false;
      }
      return !rayBlocked(at, dir.copy(r.forward), RING_APPROACH_CLEAR, r.s) &&
        !rayBlocked(at, dir.copy(r.forward).negate(), RING_APPROACH_CLEAR, r.s);
    };
    const dropRibbons = new Set<number>();
    const dropRings = new Set<GliderRingDef>();
    for (const r of rings) {
      if (hoopClear(r, r.position)) continue;
      side.set(-r.forward.z, 0, r.forward.x).normalize();
      // A slalom gate already sits off to one side of its ribbon's line. Sliding it further out (GL-2) left 44 m swings
      // between gates 40 m apart, which turned into head-on wall strikes, so a gate only slides back toward the line.
      const gm = r.kind === 'slalom' ? gorgeAt(r.s).mid : null;
      const out = gm ? (r.position.x - gm.x) * side.x + (r.position.z - gm.z) * side.z : 0;
      let moved = false;
      for (const [lat, lift] of RING_NUDGES) {
        if (lat * out > 0) continue;
        probe.copy(r.position).addScaledVector(side, lat);
        probe.y += lift;
        if (probe.y < path.sampleDualWall(r.s).riverY + r.radius + 2) continue;
        if (hoopClear(r, probe)) {
          r.position.copy(probe);
          moved = true;
          break;
        }
      }
      if (moved || r.kind === 'finish') continue;
      if (r.kind === 'slalom' && r.ribbonId !== undefined) dropRibbons.add(r.ribbonId);
      else dropRings.add(r);
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      if (dropRings.has(r) || (r.ribbonId !== undefined && dropRibbons.has(r.ribbonId))) rings.splice(i, 1);
    }
  }

  // 3. Plan Rising Canyon Thermal Updraft Columns
  let nextThermalId = 1;
  const thermalSpacing = 230;
  for (let s = 210; s < finishS - 120; s += thermalSpacing) {
    const ts = s + rng.range(-38, 38);
    const g = gorgeAt(ts);
    const maxLat = Math.max(3, Math.min(18, g.wallSpan * 0.18));
    const lat = rng.range(-maxLat, maxLat);
    const center = g.mid.clone().addScaledVector(g.right, lat);
    const topY = Math.max(g.dw.leftY, g.dw.rightY) + 75;
    thermals.push({
      id: nextThermalId++,
      s: ts,
      x: center.x,
      z: center.z,
      baseY: g.dw.riverY - 1,
      topY,
      radius: rng.range(15, 20),
      strength: rng.range(17.5, 22.5),
      phase: rng.range(0, Math.PI * 2),
    });
  }

  // 4. Build Ring 3D Meshes
  const brassMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xd9a148,
      emissive: 0x6b3a08,
      emissiveIntensity: 0.45,
      roughness: 0.36,
      metalness: 0.72,
    })
  );
  applyCanyonAerialHaze(brassMat, uniforms);

  const ringVisuals: Array<{
    def: GliderRingDef;
    group: THREE.Group;
    haloMat: THREE.MeshBasicMaterial;
    innerSpin: THREE.Object3D;
    baseColor: THREE.Color;
  }> = [];

  for (const r of rings) {
    const rGroup = new THREE.Group();
    rGroup.position.copy(r.position);
    rGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), r.forward);

    const tubeR = r.kind === 'finish' ? 0.62 : 0.34;
    const outerGeo = track(new THREE.TorusGeometry(r.radius, tubeR, 10, 32));
    const outerMesh = new THREE.Mesh(outerGeo, brassMat);
    outerMesh.userData.nonBlocking = true;
    outerMesh.userData.skipFarCascade = true;
    rGroup.add(outerMesh);

    const baseColor =
      r.kind === 'finish'
        ? new THREE.Color(0x5dffb8)
        : r.kind === 'under_bridge'
          ? new THREE.Color(0xff7733)
          : r.kind === 'river'
            ? new THREE.Color(0x5ae6ff)
            : r.kind === 'boost'
              ? new THREE.Color(0xff5cf0)
              : r.kind === 'slalom'
                ? new THREE.Color(0xb6ff4a)
                : new THREE.Color(0xffca4a);

    const haloMat = track(
      new THREE.MeshBasicMaterial({
        color: baseColor.clone(),
        transparent: true,
        opacity: r.kind === 'finish' ? 0.56 : 0.44,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const haloGeo = track(new THREE.RingGeometry(r.radius * 0.76, r.radius * 0.98, 32));
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    haloMesh.userData.nonBlocking = true;
    haloMesh.userData.skipFarCascade = true;
    haloMesh.renderOrder = 6;
    rGroup.add(haloMesh);

    // Spinning wind-vane chevrons around perimeter so rings pop visually against redrock
    const innerSpin = new THREE.Group();
    const chevronGeo = track(new THREE.ConeGeometry(r.kind === 'finish' ? 1.15 : 0.65, r.kind === 'finish' ? 2.4 : 1.5, 4));
    const count = r.kind === 'finish' ? 8 : 4;
    for (let k = 0; k < count; k++) {
      const ang = (k / count) * Math.PI * 2;
      const cMesh = new THREE.Mesh(chevronGeo, haloMat);
      cMesh.position.set(Math.cos(ang) * (r.radius + 1.0), Math.sin(ang) * (r.radius + 1.0), 0);
      cMesh.rotation.z = ang + Math.PI * 0.5;
      cMesh.userData.nonBlocking = true;
      cMesh.userData.skipFarCascade = true;
      innerSpin.add(cMesh);
    }
    rGroup.add(innerSpin);

    group.add(rGroup);
    ringVisuals.push({ def: r, group: rGroup, haloMat, innerSpin, baseColor });
  }

  // 5. Build Thermal Updraft Column Meshes
  const thermalGeo = track(new THREE.CylinderGeometry(1.0, 0.72, 1.0, 16, 12, true).translate(0, 0.5, 0));
  const warmCol = path.theme.sunShaftColor.clone().lerp(new THREE.Color(0xffe19c), 0.55);
  const coolCol = new THREE.Color(0x9ff3ff);
  const thermalVisuals: Array<{ def: GliderThermalDef; mesh: THREE.Mesh }> = [];

  for (const th of thermals) {
    const height = Math.max(40, th.topY - th.baseY);
    const mat = track(
      new THREE.ShaderMaterial({
        vertexShader: THERMAL_VERT,
        fragmentShader: THERMAL_FRAG,
        uniforms: {
          uTime: uniforms.uTime,
          uPhase: { value: th.phase },
          uColorWarm: { value: warmCol },
          uColorCool: { value: coolCol },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    const mesh = new THREE.Mesh(thermalGeo, mat);
    mesh.position.set(th.x, th.baseY, th.z);
    mesh.scale.set(th.radius * 0.72, height, th.radius * 0.72);
    mesh.userData.nonBlocking = true;
    mesh.userData.skipFarCascade = true;
    mesh.renderOrder = 6;
    group.add(mesh);
    thermalVisuals.push({ def: th, mesh });
  }

  const passedColor = new THREE.Color(0x52f29c);

  return {
    group,
    rings,
    thermals,
    launchOrigin,
    launchForward,
    markRingPassed(ringId: number) {
      for (const rv of ringVisuals) {
        if (rv.def.id === ringId) {
          rv.def.passed = true;
          rv.haloMat.color.copy(passedColor);
          rv.haloMat.opacity = 0.22;
          break;
        }
      }
    },
    reset() {
      for (const rv of ringVisuals) {
        rv.def.passed = false;
        rv.def.missed = false;
        rv.haloMat.color.copy(rv.baseColor);
        rv.haloMat.opacity = rv.def.kind === 'finish' ? 0.56 : 0.44;
        rv.group.scale.setScalar(1);
      }
    },
    update(time: number, playerS: number) {
      // Flutter launch windsocks
      for (let i = 0; i < launchFlags.length; i++) {
        launchFlags[i].rotation.y = Math.sin(time * 7.5 + i * 1.4) * 0.22;
      }

      // Highlight the next upcoming unpassed ring and cull far rings/thermals cleanly
      let nextMarked = false;
      for (let i = 0; i < ringVisuals.length; i++) {
        const rv = ringVisuals[i];
        const ds = rv.def.s - playerS;
        const visible = ds > -140 && ds < 980;
        rv.group.visible = visible;
        if (!visible) continue;

        const isNext = !nextMarked && !rv.def.passed && ds > -15;
        if (isNext) nextMarked = true;

        rv.innerSpin.rotation.z = time * (isNext ? 1.65 : 0.75) * (i % 2 === 0 ? 1 : -1);
        if (!rv.def.passed) {
          const pulse = isNext ? 0.56 + Math.sin(time * 5.2) * 0.20 : 0.34;
          rv.haloMat.opacity = rv.def.kind === 'finish' ? 0.58 + Math.sin(time * 3.8) * 0.16 : pulse;
          const sc = isNext ? 1.0 + Math.sin(time * 4.5) * 0.04 : 1.0;
          rv.group.scale.setScalar(sc);
        }
      }

      for (let i = 0; i < thermalVisuals.length; i++) {
        const tv = thermalVisuals[i];
        const ds = tv.def.s - playerS;
        tv.mesh.visible = ds > -160 && ds < 920;
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
