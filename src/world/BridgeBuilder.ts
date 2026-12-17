import * as THREE from 'three';
import { BridgeDef, CanyonPath } from './CanyonPath';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createArrowBoardTexture } from './TurnSigns';
import type { SolidStructureColliderData } from './WorldObstacles';

/** A rope bridge's walkway and which vertices & stretch of trail each plank covers. */
export interface BridgeDeck {
  mesh: THREE.Mesh;
  planks: { start: number; count: number; s: number }[];
}

export interface CanyonBridgesRig {
  group: THREE.Group;
  solidObjects: SolidStructureColliderData[];
  lanternPositions: THREE.Vector3[];
  /** Rope bridge decks by bridge id. */
  decks: Map<number, BridgeDeck>;
  updateVisibility: (playerS: number, playerPos?: THREE.Vector3) => void;
  dispose: () => void;
}

function buildTubeAlongPoints(
  points: THREE.Vector3[],
  radius: number,
  radialSegments = 6
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, Math.max(12, points.length * 2), radius, radialSegments, false);
}

interface CachedRopeTextures {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  hangerMap: THREE.DataTexture;
  hangerNor: THREE.DataTexture;
}
let cachedRopeTextures: CachedRopeTextures | null = null;

/**
 * Generates (and caches across seed reloads) a tileable twisted 3-strand weathered hemp rope
 * diffuse + normal + roughness texture set for bridge handrails, catenaries, and vertical hangers.
 */
function getCachedTwistedRopeTextures(): CachedRopeTextures {
  if (cachedRopeTextures) return cachedRopeTextures;
  const size = 128;
  const diff = new Uint8Array(size * size * 4);
  const norm = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const TWO_PI = Math.PI * 2;

  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  for (let y = 0; y < size; y++) {
    const v = y / size; // circumference
    for (let x = 0; x < size; x++) {
      const u = x / size; // length along rope
      // 3-strand helical twist + fine twisted hemp fibers
      const strandPhase = (u * 4.0 + v * 3.0) * TWO_PI;
      const strand = Math.pow(0.5 + 0.5 * Math.sin(strandPhase), 0.72);
      const groove = Math.pow(0.5 + 0.5 * Math.sin(strandPhase + Math.PI), 2.4);
      const fiber = 0.5 + 0.5 * Math.sin((u * 18.0 - v * 12.0) * TWO_PI + hash(x & 31, y & 31) * 1.4);
      const fray = hash(x, y) * 0.14;

      const h = strand * 0.78 + fiber * 0.16 + fray * 0.06;
      height[y * size + x] = h;

      // Fine sun-bleached rustic braided hemp tan with natural weave variation
      const shade = 0.44 + strand * 0.42 + fiber * 0.14 - groove * 0.16;
      const r = Math.min(255, Math.max(0, Math.round(182 * shade)));
      const g = Math.min(255, Math.max(0, Math.round(148 * shade)));
      const b = Math.min(255, Math.max(0, Math.round(106 * shade)));
      const idx = (y * size + x) * 4;
      diff[idx] = r;
      diff[idx + 1] = g;
      diff[idx + 2] = b;
      diff[idx + 3] = 255;

      const rVal = Math.min(255, Math.max(0, Math.round((0.86 + groove * 0.12 - fiber * 0.06) * 255)));
      rough[idx] = rVal;
      rough[idx + 1] = rVal;
      rough[idx + 2] = rVal;
      rough[idx + 3] = 255;
    }
  }

  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (height[y * size + xp] - height[y * size + xm]) * 3.2;
      const dy = (height[yp * size + x] - height[ym * size + x]) * 3.2;
      const inv = 1 / Math.hypot(-dx, -dy, 1.0);
      const idx = (y * size + x) * 4;
      norm[idx] = Math.round(((-dx * inv) * 0.5 + 0.5) * 255);
      norm[idx + 1] = Math.round(((-dy * inv) * 0.5 + 0.5) * 255);
      norm[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      norm[idx + 3] = 255;
    }
  }

  const setup = (data: Uint8Array, srgb: boolean) => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(96, 2);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  };

  const map = setup(diff, true);
  const normalMap = setup(norm, false);
  const roughnessMap = setup(rough, false);
  const hangerMap = map.clone();
  hangerMap.repeat.set(2, 6);
  hangerMap.needsUpdate = true;
  const hangerNor = normalMap.clone();
  hangerNor.repeat.set(2, 6);
  hangerNor.needsUpdate = true;

  cachedRopeTextures = { map, normalMap, roughnessMap, hangerMap, hangerNor };
  return cachedRopeTextures;
}

/**
 * Injects gentle canyon wind flutter + cloud shadows + aerial perspective into bridge pennant flags.
 */
function applyPennantWindShader(
  material: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms
): void {
  material.customProgramCacheKey = () => 'bridge-pennant-wind';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        varying vec3 vCanyonWorldPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Flag hangs down from y=0 to y=-0.52; flutter grows toward free tip
          float tip = clamp(-position.y * 2.0, 0.0, 1.0);
          vec4 instOrigin = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix * instOrigin;
          #endif
          instOrigin = modelMatrix * instOrigin;
          float phase = uTime * 6.5 + instOrigin.x * 0.45 + instOrigin.z * 0.38;
          float wave = sin(phase + position.y * 9.0) * 0.14 + sin(phase * 1.7 + position.x * 6.0) * 0.06;
          transformed.z += wave * tip * tip;
          transformed.x += (0.09 + 0.05 * sin(phase * 0.6)) * tip;
        }`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uHazeCoolColor;
        uniform vec3 uHazeWarmColor;
        uniform float uHazeDensity;
        varying vec3 vCanyonWorldPos;`
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          vec3 toFrag = vCanyonWorldPos - cameraPosition;
          float dist = length(toFrag);
          float distMask = smoothstep(26.0, 175.0, dist);
          float optD = dist * uHazeDensity * (0.08 + 0.92 * distMask);
          vec3 trans = max(exp(-optD * vec3(0.58, 0.84, 1.24)), vec3(0.18));
          outgoingLight = outgoingLight * trans + uHazeCoolColor * (1.0 - trans);
        }
        #include <opaque_fragment>`
      );
  };
}

/**
 * Builds all gorge crossings (Swinging Timber & Rope Suspension Bridges + Natural Sandstone Arches)
 * plus the Y-junction fork cairn & directional trailhead signpost.
 */
export function buildCanyonBridges(
  path: CanyonPath,
  rockMaterial: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms
): CanyonBridgesRig {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];

  // Photoscanned weathered wooden plank material (per-plank individual board UV cutouts + vertex-color weathering)
  const plankMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: uniforms.planks.armMap,
    aoMap: uniforms.planks.armMap,
    aoMapIntensity: 0.70,
    roughness: 0.90,
    metalness: 0.02,
    color: 0xffffff,
    vertexColors: true,
  });
  applyCanyonAerialHaze(plankMat, uniforms, 'bridge-planks');
  disposables.push(plankMat);

  const heavyTimberMat = new THREE.MeshStandardMaterial({
    map: uniforms.planks.map,
    normalMap: uniforms.planks.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: uniforms.planks.armMap,
    color: 0xa68668,
    roughness: 0.92,
    metalness: 0.02,
  });
  applyCanyonAerialHaze(heavyTimberMat, uniforms, 'bridge-heavy-timber');
  disposables.push(heavyTimberMat);

  const ropeTex = getCachedTwistedRopeTextures();

  const ropeMat = new THREE.MeshStandardMaterial({
    map: ropeTex.map,
    normalMap: ropeTex.normalMap,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: ropeTex.roughnessMap,
    color: 0xd4bea0,
    roughness: 0.98,
    metalness: 0.0,
    envMapIntensity: 0.22,
  });
  applyCanyonAerialHaze(ropeMat, uniforms, 'bridge-hemp-rope');
  disposables.push(ropeMat);

  // Shorter-repeat rope material for vertical hangers so hemp spiral stays proportional to length
  const hangerRopeMat = new THREE.MeshStandardMaterial({
    map: ropeTex.hangerMap,
    normalMap: ropeTex.hangerNor,
    normalScale: new THREE.Vector2(1.0, 1.0),
    color: 0xcab494,
    roughness: 0.96,
    metalness: 0.0,
  });
  applyCanyonAerialHaze(hangerRopeMat, uniforms, 'bridge-hanger-rope');
  disposables.push(hangerRopeMat);

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x3a2f2a,
    roughness: 0.62,
    metalness: 0.72,
  });
  applyCanyonAerialHaze(ironMat, uniforms, 'bridge-iron');
  disposables.push(ironMat);

  const pennantMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyPennantWindShader(pennantMat, uniforms);
  disposables.push(pennantMat);

  const solidObjects: SolidStructureColliderData[] = [];
  const lanternPositions: THREE.Vector3[] = [];
  const decks = new Map<number, BridgeDeck>();
  const lanternFlameMat = new THREE.MeshStandardMaterial({
    color: 0xffc46b,
    emissive: 0xff7e1c,
    emissiveIntensity: 2.8,
    roughness: 0.22,
  });
  disposables.push(lanternFlameMat);
  const visEntries: {
    sStart: number;
    sEnd: number;
    cx: number;
    cz: number;
    radius: number;
    object: THREE.Object3D;
    shadowCasters: THREE.Object3D[];
    inShadow: boolean;
  }[] = [];

  const registerVisEntry = (sStart: number, sEnd: number, object: THREE.Object3D) => {
    const shadowCasters: THREE.Object3D[] = [];
    object.traverse((ch) => {
      if (ch.castShadow) shadowCasters.push(ch);
    });
    const box = new THREE.Box3().setFromObject(object);
    const center = new THREE.Vector3();
    box.getCenter(center);
    const size = new THREE.Vector3();
    box.getSize(size);
    const radius = Math.hypot(size.x, size.z) * 0.5 + 12;
    visEntries.push({ sStart, sEnd, cx: center.x, cz: center.z, radius, object, shadowCasters, inShadow: true });
  };

  for (const br of path.bridges) {
    if (br.style === 'rope_suspension') {
      const brObj = buildRopeSuspensionBridge(
        path,
        br,
        plankMat,
        heavyTimberMat,
        ropeMat,
        hangerRopeMat,
        ironMat,
        pennantMat,
        lanternFlameMat,
        lanternPositions,
        group,
        disposables,
        decks
      );
      solidObjects.push({ sStart: br.sStart - 12, sEnd: br.sEnd + 12, object: brObj });
      registerVisEntry(br.sStart - 12, br.sEnd + 12, brObj);
    } else {
      const archObj = buildNaturalSandstoneArch(path, br, rockMaterial, group, disposables);
      solidObjects.push({ sStart: br.sStart - 10, sEnd: br.sEnd + 10, object: archObj });
      registerVisEntry(br.sStart - 10, br.sEnd + 10, archObj);
    }
  }

  for (const fz of path.forkZones) {
    const forkObj = buildForkJunctionSignpost(path, fz, rockMaterial, heavyTimberMat, uniforms, group, disposables);
    solidObjects.push({
      sStart: fz.sSplitDecision - 18,
      sEnd: fz.sSplitDecision + 4,
      object: forkObj,
    });
    registerVisEntry(fz.sSplitDecision - 18, fz.sSplitDecision + 4, forkObj);
  }

  return {
    group,
    solidObjects,
    lanternPositions,
    decks,
    updateVisibility(playerS: number, playerPos?: THREE.Vector3) {
      for (let i = 0; i < visEntries.length; i++) {
        const e = visEntries[i];
        let visible: boolean;
        let wantShadow: boolean;
        if (path.isCircuit && playerPos) {
          const dist = Math.hypot(e.cx - playerPos.x, e.cz - playerPos.z) - e.radius;
          visible = dist < 960;
          wantShadow = visible && dist < 115;
        } else {
          visible = e.sEnd >= playerS - 190 && e.sStart <= playerS + 920;
          wantShadow = visible && e.sEnd >= playerS - 80 && e.sStart <= playerS + 85;
        }
        e.object.visible = visible;
        if (wantShadow !== e.inShadow) {
          e.inShadow = wantShadow;
          for (let j = 0; j < e.shadowCasters.length; j++) {
            e.shadowCasters[j].castShadow = wantShadow;
          }
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

// Exact U-coordinate bounds of the 8 individual vertical wooden boards in `weathered_planks_diff_1k.jpg`,
// inset cleanly from the dark inter-board seams so each 3D plank cuts out one genuine board with lengthwise grain!
const PLANK_BOARD_STRIPS: readonly [number, number][] = [
  [0.072, 0.155],
  [0.180, 0.267],
  [0.293, 0.381],
  [0.407, 0.492],
  [0.517, 0.603],
  [0.629, 0.715],
  [0.741, 0.828],
  [0.854, 0.938],
];

const PLANK_WOOD_TINTS: readonly [number, number, number][] = [
  [1.14, 1.02, 0.88], // sun-bleached desert driftwood tan
  [1.18, 0.96, 0.76], // warm dry canyon pine
  [0.92, 0.78, 0.64], // dark aged creosote timber
  [1.04, 0.90, 0.74], // weathered dusty oak
  [1.22, 1.02, 0.81], // newer replacement cedar plank
  [0.98, 0.86, 0.75], // silvered desert sun-baked board
];

function buildRopeSuspensionBridge(
  path: CanyonPath,
  br: BridgeDef,
  plankMat: THREE.MeshStandardMaterial,
  timberMat: THREE.MeshStandardMaterial,
  ropeMat: THREE.MeshStandardMaterial,
  hangerRopeMat: THREE.MeshStandardMaterial,
  ironMat: THREE.MeshStandardMaterial,
  pennantMat: THREE.MeshStandardMaterial,
  lanternFlameMat: THREE.MeshStandardMaterial,
  lanternPositions: THREE.Vector3[],
  parent: THREE.Group,
  disposables: { dispose: () => void }[],
  decks: Map<number, BridgeDeck>
): THREE.Group {
  const bridgeGroup = new THREE.Group();
  const planks: BridgeDeck['planks'] = [];
  const rng = new SeededRandom(`${path.seed}-rope-br-${br.id}`);

  const sSpan = br.sEnd - br.sStart;
  const dummy = new THREE.Object3D();
  const leftRailPts: THREE.Vector3[] = [];
  const rightRailPts: THREE.Vector3[] = [];
  const leftMainCablePts: THREE.Vector3[] = [];
  const rightMainCablePts: THREE.Vector3[] = [];
  const leftStringerPts: THREE.Vector3[] = [];
  const rightStringerPts: THREE.Vector3[] = [];
  const leftCurbPts: THREE.Vector3[] = [];
  const rightCurbPts: THREE.Vector3[] = [];

  const hangerPositions: {
    x: number;
    yBottom: number;
    yRail: number;
    yTop: number;
    z: number;
    yaw: number;
    idx: number;
  }[] = [];

  const towerHeightAboveDeck = 5.6;
  const cableMidHeight = 1.35;
  const railHeight = 1.05;
  const railOffset = br.deckHalfWidth + 0.14;

  // 1. Build a dense true-3D arc-length table along the bridge spline so plank spacing is uniform in real meters
  //    (eliminating the mid-span stretching caused by diagonal gorge S-curves!)
  const arcSamples = 260;
  const sArcStart = br.sStart - 0.45;
  const sArcEnd = br.sEnd + 0.45;
  const arcPts: THREE.Vector3[] = new Array(arcSamples + 1);
  const arcS: number[] = new Array(arcSamples + 1);
  const cumLen: number[] = new Array(arcSamples + 1);
  cumLen[0] = 0;

  for (let i = 0; i <= arcSamples; i++) {
    const f = i / arcSamples;
    const s = sArcStart + f * (sArcEnd - sArcStart);
    const ps = path.samplePath(s, br.branch);
    arcS[i] = s;
    arcPts[i] = new THREE.Vector3(ps.trailPos.x, ps.ledgeY, ps.trailPos.z);
    if (i > 0) {
      cumLen[i] = cumLen[i - 1] + arcPts[i].distanceTo(arcPts[i - 1]);
    }
  }
  const totalBridgeLen3D = cumLen[arcSamples];

  const sampleBridgeAtArcDist = (dist3D: number) => {
    const clamped = Math.max(0, Math.min(totalBridgeLen3D, dist3D));
    let lo = 0;
    let hi = arcSamples;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= clamped) lo = mid;
      else hi = mid;
    }
    const segLen = Math.max(1e-5, cumLen[hi] - cumLen[lo]);
    const t = (clamped - cumLen[lo]) / segLen;
    const pos = new THREE.Vector3().lerpVectors(arcPts[lo], arcPts[hi], t);
    const s = arcS[lo] + (arcS[hi] - arcS[lo]) * t;

    const i0 = Math.max(0, lo - 2);
    const i1 = Math.min(arcSamples, hi + 2);
    const tan3D = new THREE.Vector3().subVectors(arcPts[i1], arcPts[i0]).normalize();
    const horizLen = Math.hypot(tan3D.x, tan3D.z) || 1;
    const right2D = new THREE.Vector3(-tan3D.z / horizLen, 0, tan3D.x / horizLen);
    return { pos, s, tan3D, right2D };
  };

  // 2. Sample cable, handrail, under-deck stringer, and wheel-guard curb points uniformly along 3D length
  const cableSteps = 32;
  for (let i = 0; i <= cableSteps; i++) {
    const u = i / cableSteps;
    const sample = sampleBridgeAtArcDist(u * totalBridgeLen3D);
    const uNorm = Math.max(0, Math.min(1, (sample.s - br.sStart) / sSpan));
    const catenaryH =
      cableMidHeight + (towerHeightAboveDeck - cableMidHeight) * Math.pow(2.0 * uNorm - 1.0, 2.0);

    const lx = sample.pos.x - sample.right2D.x * railOffset;
    const lz = sample.pos.z - sample.right2D.z * railOffset;
    const rx = sample.pos.x + sample.right2D.x * railOffset;
    const rz = sample.pos.z + sample.right2D.z * railOffset;

    leftMainCablePts.push(new THREE.Vector3(lx, sample.pos.y + catenaryH, lz));
    rightMainCablePts.push(new THREE.Vector3(rx, sample.pos.y + catenaryH, rz));
    leftRailPts.push(new THREE.Vector3(lx, sample.pos.y + railHeight, lz));
    rightRailPts.push(new THREE.Vector3(rx, sample.pos.y + railHeight, rz));

    const stOff = br.deckHalfWidth * 0.72;
    leftStringerPts.push(
      new THREE.Vector3(
        sample.pos.x - sample.right2D.x * stOff,
        sample.pos.y - 0.19,
        sample.pos.z - sample.right2D.z * stOff
      )
    );
    rightStringerPts.push(
      new THREE.Vector3(
        sample.pos.x + sample.right2D.x * stOff,
        sample.pos.y - 0.19,
        sample.pos.z + sample.right2D.z * stOff
      )
    );

    // Bolted timber wheel-guard curb rails clamping down the outer shoulders of the planks
    const curbOff = br.deckHalfWidth - 0.22;
    leftCurbPts.push(
      new THREE.Vector3(
        sample.pos.x - sample.right2D.x * curbOff,
        sample.pos.y + 0.055,
        sample.pos.z - sample.right2D.z * curbOff
      )
    );
    rightCurbPts.push(
      new THREE.Vector3(
        sample.pos.x + sample.right2D.x * curbOff,
        sample.pos.y + 0.055,
        sample.pos.z + sample.right2D.z * curbOff
      )
    );

    if (i > 0 && i < cableSteps) {
      const hYaw = Math.atan2(-sample.tan3D.x, -sample.tan3D.z);
      hangerPositions.push(
        {
          x: lx,
          yBottom: sample.pos.y - 0.10,
          yRail: sample.pos.y + railHeight,
          yTop: sample.pos.y + catenaryH,
          z: lz,
          yaw: hYaw,
          idx: i,
        },
        {
          x: rx,
          yBottom: sample.pos.y - 0.10,
          yRail: sample.pos.y + railHeight,
          yTop: sample.pos.y + catenaryH,
          z: rz,
          yaw: hYaw,
          idx: i,
        }
      );
    }
  }

  // 3. Build tightly spaced, beveled individual wooden planks in 1 merged BufferGeometry:
  //    - Each plank cuts out ONE random individual board strip from `PLANK_BOARD_STRIPS` with wood grain
  //      oriented lengthwise along the plank (V along plank X, U across plank Z) -> zero cross-seams!
  //    - Varying board widths (22..37 cm), ragged hand-sawn outer ends (+-11 cm), tight 2.5..6.5 cm gaps,
  //      chamfered top edges that catch sun highlights, and per-plank weathering + center tire-track patina.
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const baseHalfW = br.deckHalfWidth * 1.02;
  const localRight = new THREE.Vector3();
  const localUp = new THREE.Vector3();
  const localFwd = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);

  const preCollapsedGap = path.collapsedBridgeIds.has(br.id) ? path.getCollapsedBridgeGap(br) : null;

  let cursorDist = 0.16;
  while (cursorDist < totalBridgeLen3D - 0.16) {
    // Mix narrow slats (22-26cm), standard boards (27-32cm), and occasional wide heavy timbers (33-38cm)
    const plankDepth = rng.chance(0.22)
      ? rng.range(0.33, 0.38)
      : rng.chance(0.25)
        ? rng.range(0.22, 0.26)
        : rng.range(0.265, 0.325);
    const centerDist = cursorDist + plankDepth * 0.5;
    if (centerDist > totalBridgeLen3D - 0.12) break;

    const sample = sampleBridgeAtArcDist(centerDist);
    if (preCollapsedGap && sample.s >= preCollapsedGap.sGapStart && sample.s <= preCollapsedGap.sGapEnd) {
      cursorDist += plankDepth + rng.range(0.025, 0.065);
      continue;
    }

    // Build orthonormal local plank frame with slight rustic twist/jitter
    const yawJitter = rng.range(-0.014, 0.014);
    const rollJitter = rng.range(-0.010, 0.010);
    const yJitter = rng.range(-0.009, 0.009);

    localFwd.copy(sample.tan3D);
    localFwd.x += sample.right2D.x * yawJitter;
    localFwd.z += sample.right2D.z * yawJitter;
    localFwd.normalize();

    localRight.crossVectors(localFwd, worldUp).normalize();
    localRight.y += rollJitter;
    localRight.normalize();
    localUp.crossVectors(localRight, localFwd).normalize();

    const cx = sample.pos.x + localRight.x * rng.range(-0.045, 0.045);
    const cy = sample.pos.y + yJitter;
    const cz = sample.pos.z + localRight.z * rng.range(-0.045, 0.045);

    // Ragged hand-sawn left & right plank ends
    const xLeft = -(baseHalfW + rng.range(-0.09, 0.11));
    const xRight = baseHalfW + rng.range(-0.09, 0.11);
    const xStations = [xLeft, 0.0, xRight];

    const hd = plankDepth * 0.5;
    const thick = rng.range(0.115, 0.148);
    const bevel = Math.min(0.020, hd * 0.14);

    // Pick ONE clean individual board cutout from the photoscan + random lengthwise V-window & flips
    const strip = PLANK_BOARD_STRIPS[rng.int(0, PLANK_BOARD_STRIPS.length - 1)];
    const flipU = rng.chance(0.5);
    const u0 = flipU ? strip[1] : strip[0];
    const u1 = flipU ? strip[0] : strip[1];
    const uEdge0 = u0 + (u1 - u0) * 0.12;
    const uEdge1 = u1 - (u1 - u0) * 0.12;

    const vStart = rng.range(0.0, 1.0);
    const vSpan = rng.range(0.58, 0.96) * (rng.chance(0.5) ? 1 : -1);
    const vAtX = (x: number) => vStart + ((x - xLeft) / Math.max(0.1, xRight - xLeft)) * vSpan;

    // Pick per-plank wood weathering tint
    const tint = PLANK_WOOD_TINTS[rng.int(0, PLANK_WOOD_TINTS.length - 1)];
    const brightJitter = rng.range(0.90, 1.08);
    const tr = tint[0] * brightJitter;
    const tg = tint[1] * brightJitter;
    const tb = tint[2] * brightJitter;

    // 6-point beveled cross-section in local (y, z) around top surface y = 0:
    // 0: bottom-back, 1: upper-back, 2: top-back-bevel, 3: top-front-bevel, 4: upper-front, 5: bottom-front
    const profY = [-thick, -bevel, 0.0, 0.0, -bevel, -thick];
    const profZ = [-hd, -hd, -hd + bevel, hd - bevel, hd, hd];
    const profU = [u0, uEdge0, uEdge0, uEdge1, uEdge1, u1];
    const profShade = [0.58, 0.88, 1.0, 1.0, 0.88, 0.58];

    const baseVert = positions.length / 3;

    const pushLocalVert = (lx: number, ly: number, lz: number, u: number, v: number, cr: number, cg: number, cb: number) => {
      positions.push(
        cx + localRight.x * lx + localUp.x * ly + localFwd.x * lz,
        cy + localRight.y * lx + localUp.y * ly + localFwd.y * lz,
        cz + localRight.z * lx + localUp.z * ly + localFwd.z * lz
      );
      uvs.push(u, v);
      colors.push(cr, cg, cb);
    };

    for (let sx = 0; sx < 3; sx++) {
      const lx = xStations[sx];
      const vCoord = vAtX(lx);
      // Warm dusty red-sand accumulation along outer shoulders vs weathered tire line down the middle
      const trackWear = sx === 1 ? 0.91 : 1.04;
      const dustR = sx === 1 ? 1.0 : 1.07;
      const dustG = sx === 1 ? 1.0 : 0.99;
      const dustB = sx === 1 ? 1.0 : 0.90;
      for (let p = 0; p < 6; p++) {
        const sh = profShade[p] * trackWear;
        pushLocalVert(lx, profY[p], profZ[p], profU[p], vCoord, tr * sh * dustR, tg * sh * dustG, tb * sh * dustB);
      }
    }

    // Connect the 3 length stations across the 5 wrap faces (bottom is open/unseen or closed cleanly!)
    for (let sx = 0; sx < 2; sx++) {
      const r0 = baseVert + sx * 6;
      const r1 = baseVert + (sx + 1) * 6;
      // 5 wrapped faces + bottom face (6 quads around ring)
      for (let p = 0; p < 6; p++) {
        const pNext = (p + 1) % 6;
        const a = r0 + p;
        const b = r0 + pNext;
        const d = r1 + p;
        const e = r1 + pNext;
        indices.push(a, d, b, b, d, e);
      }
    }

    // Left & Right rough-sawn end caps
    for (const isRightCap of [false, true]) {
      const capBase = positions.length / 3;
      const lx = isRightCap ? xRight : xLeft;
      const vCap = vAtX(lx);
      const endShade = 0.70;
      pushLocalVert(lx, -thick, -hd, u0, vCap, tr * endShade, tg * endShade, tb * endShade);
      pushLocalVert(lx, 0.0, -hd + bevel, u0, vCap + 0.04, tr * endShade, tg * endShade, tb * endShade);
      pushLocalVert(lx, 0.0, hd - bevel, u1, vCap + 0.04, tr * endShade, tg * endShade, tb * endShade);
      pushLocalVert(lx, -thick, hd, u1, vCap, tr * endShade, tg * endShade, tb * endShade);
      if (isRightCap) {
        indices.push(capBase, capBase + 2, capBase + 1, capBase, capBase + 3, capBase + 2);
      } else {
        indices.push(capBase, capBase + 1, capBase + 2, capBase, capBase + 2, capBase + 3);
      }
    }

    planks.push({ start: baseVert, count: positions.length / 3 - baseVert, s: sample.s });

    // Advance by plank width + realistic tight suspension-bridge gap (2.4..5.8 cm, occasional 6.5..9.2 cm weathered gap)
    const gap = rng.chance(0.14) ? rng.range(0.065, 0.092) : rng.range(0.024, 0.056);
    cursorDist += plankDepth + gap;
  }

  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const uvAttr = new THREE.Float32BufferAttribute(uvs, 2);
  deckGeo.setAttribute('uv', uvAttr);
  deckGeo.setAttribute('uv1', uvAttr);
  deckGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  deckGeo.setIndex(indices);
  deckGeo.computeVertexNormals();
  disposables.push(deckGeo);

  const deckMesh = new THREE.Mesh(deckGeo, plankMat);
  deckMesh.castShadow = true;
  deckMesh.receiveShadow = true;
  bridgeGroup.add(deckMesh);
  decks.set(br.id, { mesh: deckMesh, planks });

  // Bolted longitudinal timber curb rails along outer plank shoulders
  for (const pts of [leftCurbPts, rightCurbPts]) {
    const geo = buildTubeAlongPoints(pts, 0.062, 4);
    disposables.push(geo);
    const m = new THREE.Mesh(geo, timberMat);
    m.castShadow = true;
    m.receiveShadow = true;
    bridgeGroup.add(m);
  }

  // Build catenary main cables, handrails, and under-deck timber stringers
  for (const pts of [leftMainCablePts, rightMainCablePts]) {
    const geo = buildTubeAlongPoints(pts, 0.075, 6);
    disposables.push(geo);
    const m = new THREE.Mesh(geo, ropeMat);
    m.castShadow = true;
    bridgeGroup.add(m);
  }
  for (const pts of [leftRailPts, rightRailPts]) {
    const geo = buildTubeAlongPoints(pts, 0.048, 5);
    disposables.push(geo);
    const m = new THREE.Mesh(geo, ropeMat);
    m.castShadow = true;
    bridgeGroup.add(m);
  }
  for (const pts of [leftStringerPts, rightStringerPts]) {
    const geo = buildTubeAlongPoints(pts, 0.11, 5);
    disposables.push(geo);
    const m = new THREE.Mesh(geo, timberMat);
    m.castShadow = true;
    bridgeGroup.add(m);
  }

  // Vertical twisted-hemp hangers + wrought-iron cable clamps, handrail shackles & wind-fluttering trail pennants
  if (hangerPositions.length > 0) {
    const hangerGeo = new THREE.CylinderGeometry(0.028, 0.028, 1.0, 6);
    const clampGeo = new THREE.CylinderGeometry(0.088, 0.088, 0.16, 7);
    clampGeo.rotateX(Math.PI * 0.5);
    const boltGeo = new THREE.BoxGeometry(0.14, 0.11, 0.16);
    // Triangular weathered cloth trail pennant — or rectangular Tibetan Lungta prayer flags in Himalaya!
    const isHimalayaBridge = path.theme.biomeId === 'himalaya';
    const isAlpineBridge = path.theme.biomeId === 'alpine_gorge';
    const pennantGeo = new THREE.BufferGeometry();
    if (isHimalayaBridge) {
      pennantGeo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [
            0, 0.0, -0.20,
            0, 0.0, 0.20,
            0, -0.26, -0.20,
            0, -0.26, 0.20,
            0, -0.52, -0.18,
            0, -0.52, 0.18,
          ],
          3
        )
      );
      pennantGeo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4]);
    } else {
      pennantGeo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [
            0, 0.0, -0.17,
            0, 0.0, 0.17,
            0, -0.24, -0.09,
            0, -0.24, 0.09,
            0, -0.46, 0.0,
          ],
          3
        )
      );
      pennantGeo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    }
    pennantGeo.computeVertexNormals();
    disposables.push(hangerGeo, clampGeo, boltGeo, pennantGeo);

    const hangerInst = new THREE.InstancedMesh(hangerGeo, hangerRopeMat, hangerPositions.length);
    hangerInst.castShadow = true;
    const clampInst = new THREE.InstancedMesh(clampGeo, ironMat, hangerPositions.length * 2);
    clampInst.castShadow = true;
    const boltInst = new THREE.InstancedMesh(boltGeo, ironMat, hangerPositions.length);

    const pennantEntries: { x: number; y: number; z: number; yaw: number; color: number }[] = [];
    // Traditional 5-color Tibetan Lungta order: Blue (sky), White (air), Red (fire), Green (water), Yellow (earth)
    const pennantPalette = isHimalayaBridge
      ? [0x1c5ec8, 0xf2f4f8, 0xcc2c24, 0x228444, 0xe8b422]
      : isAlpineBridge
        ? [0xc82626, 0xf0f2f4]
        : [0xb94524, 0xd49b3b, 0xceb896, 0x8d3a24];

    for (let i = 0; i < hangerPositions.length; i++) {
      const h = hangerPositions[i];
      const len = Math.max(0.2, h.yTop - h.yBottom);
      dummy.position.set(h.x, (h.yBottom + h.yTop) * 0.5, h.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, len, 1);
      dummy.updateMatrix();
      hangerInst.setMatrixAt(i, dummy.matrix);

      // Upper cable iron clamp collar (aligned along cable tangent)
      dummy.position.set(h.x, h.yTop, h.z);
      dummy.rotation.set(0, h.yaw, 0);
      dummy.scale.set(1.0, 1.0, 1.0);
      dummy.updateMatrix();
      clampInst.setMatrixAt(i * 2, dummy.matrix);

      // Lower handrail iron shackle collar
      dummy.position.set(h.x, h.yRail, h.z);
      dummy.rotation.set(0, h.yaw, 0);
      dummy.scale.set(0.80, 0.80, 0.88);
      dummy.updateMatrix();
      clampInst.setMatrixAt(i * 2 + 1, dummy.matrix);

      // Deck-edge iron bolt bracket
      dummy.position.set(h.x, h.yBottom + 0.14, h.z);
      dummy.rotation.set(0, h.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      boltInst.setMatrixAt(i, dummy.matrix);

      if (isHimalayaBridge) {
        // Dense continuous Tibetan prayer flags draped along BOTH main catenary cables & handrails!
        const flagIdx = Math.floor(i / 2);
        pennantEntries.push({
          x: h.x,
          y: h.yTop - 0.06,
          z: h.z,
          yaw: h.yaw,
          color: pennantPalette[flagIdx % pennantPalette.length],
        });
        if (h.idx % 2 === 0) {
          pennantEntries.push({
            x: h.x,
            y: h.yRail - 0.05,
            z: h.z,
            yaw: h.yaw,
            color: pennantPalette[(flagIdx + 2) % pennantPalette.length],
          });
        }
      } else if (h.idx % 3 === 1) {
        // Weathered frontier pennant every 3rd hanger pair
        pennantEntries.push({
          x: h.x,
          y: h.yTop - 0.06,
          z: h.z,
          yaw: h.yaw,
          color: pennantPalette[(h.idx + i) % pennantPalette.length],
        });
      }
    }

    // Extra intermediate prayer flags between hangers along catenary cables in Himalaya for iconic unbroken flag lines
    if (isHimalayaBridge) {
      for (const cablePts of [leftMainCablePts, rightMainCablePts]) {
        for (let ci = 0; ci < cablePts.length - 1; ci++) {
          const a = cablePts[ci];
          const b = cablePts[ci + 1];
          const segLen = a.distanceTo(b);
          const subFlags = Math.max(1, Math.min(4, Math.floor(segLen / 0.65)));
          const yaw = Math.atan2(-(b.x - a.x), -(b.z - a.z));
          for (let sf = 1; sf < subFlags; sf++) {
            const t = sf / subFlags;
            pennantEntries.push({
              x: a.x + (b.x - a.x) * t,
              y: a.y + (b.y - a.y) * t - 0.06,
              z: a.z + (b.z - a.z) * t,
              yaw,
              color: pennantPalette[(ci * 3 + sf) % pennantPalette.length],
            });
          }
        }
      }
    }

    hangerInst.userData.nonBlocking = true;
    clampInst.userData.nonBlocking = true;
    boltInst.userData.nonBlocking = true;
    hangerInst.instanceMatrix.needsUpdate = true;
    clampInst.instanceMatrix.needsUpdate = true;
    boltInst.instanceMatrix.needsUpdate = true;
    bridgeGroup.add(hangerInst, clampInst, boltInst);

    if (pennantEntries.length > 0) {
      const pennantInst = new THREE.InstancedMesh(pennantGeo, pennantMat, pennantEntries.length);
      pennantInst.userData.nonBlocking = true;
      const tmpCol = new THREE.Color();
      for (let i = 0; i < pennantEntries.length; i++) {
        const pe = pennantEntries[i];
        dummy.position.set(pe.x, pe.y, pe.z);
        dummy.rotation.set(0, pe.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        pennantInst.setMatrixAt(i, dummy.matrix);
        tmpCol.setHex(pe.color);
        pennantInst.setColorAt(i, tmpCol);
      }
      pennantInst.instanceMatrix.needsUpdate = true;
      if (pennantInst.instanceColor) pennantInst.instanceColor.needsUpdate = true;
      bridgeGroup.add(pennantInst);
    }
  }

  // Twin A-frame Timber Suspension Towers + Backstay Rock Anchor Cables at both abutments
  const postGeo = new THREE.CylinderGeometry(0.22, 0.30, towerHeightAboveDeck + 2.6, 8);
  const beamGeo = new THREE.BoxGeometry(railOffset * 2.45, 0.42, 0.46);
  const sillGeo = new THREE.BoxGeometry(railOffset * 2.35, 0.55, 1.45);
  const bollardGeo = new THREE.CylinderGeometry(0.28, 0.36, 1.3, 7);
  const towerLanternCageGeo = new THREE.ConeGeometry(0.14, 0.09, 7);
  const towerLanternGlassGeo = new THREE.CylinderGeometry(0.086, 0.072, 0.20, 8);
  disposables.push(postGeo, beamGeo, sillGeo, bollardGeo, towerLanternCageGeo, towerLanternGlassGeo);

  for (const isEnd of [false, true]) {
    const sTower = isEnd ? br.sEnd : br.sStart;
    const ps = path.samplePath(sTower, br.branch);
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);

    const tower = new THREE.Group();
    tower.position.set(ps.trailPos.x, ps.ledgeY, ps.trailPos.z);
    tower.rotation.y = yaw;

    const postL = new THREE.Mesh(postGeo, timberMat);
    postL.position.set(-railOffset, (towerHeightAboveDeck - 2.0) * 0.5 + 0.9, 0);
    postL.castShadow = true;

    const postR = new THREE.Mesh(postGeo, timberMat);
    postR.position.set(railOffset, (towerHeightAboveDeck - 2.0) * 0.5 + 0.9, 0);
    postR.castShadow = true;

    const header = new THREE.Mesh(beamGeo, timberMat);
    header.position.set(0, towerHeightAboveDeck + 0.15, 0);
    header.castShadow = true;

    const sill = new THREE.Mesh(sillGeo, timberMat);
    sill.position.set(0, -0.32, 0);
    sill.receiveShadow = true;

    // Iron cable saddles atop tower posts
    const saddleGeo = new THREE.BoxGeometry(0.56, 0.28, 0.56);
    disposables.push(saddleGeo);
    const sadL = new THREE.Mesh(saddleGeo, ironMat);
    sadL.position.set(-railOffset, towerHeightAboveDeck + 0.42, 0);
    const sadR = new THREE.Mesh(saddleGeo, ironMat);
    sadR.position.set(railOffset, towerHeightAboveDeck + 0.42, 0);

    // Backstay anchor bollards & tensioned anchor cables grounded cleanly onto solid approach rock (clamped inside gorge drop lip!)
    const backZ = isEnd ? -4.8 : 4.8;
    const sApproach = isEnd ? Math.min(path.totalLength, sTower + 5) : Math.max(0, sTower - 5);
    const psApproach = path.samplePath(sApproach, br.branch);
    const approachDy = THREE.MathUtils.clamp(psApproach.ledgeY - tower.position.y, -2.5, 2.5);
    for (const side of [-1, 1]) {
      const isGorgeDrop =
        (side < 0 && psApproach.leftBound === 'drop') || (side > 0 && psApproach.rightBound === 'drop');
      const spread = isGorgeDrop
        ? Math.min(railOffset + 0.45, Math.max(railOffset + 0.15, psApproach.halfWidth - 0.15))
        : Math.max(railOffset + 1.15, psApproach.halfWidth + 0.55);
      const bollard = new THREE.Mesh(bollardGeo, timberMat);
      bollard.position.set(side * spread, approachDy - 0.15, backZ);
      bollard.castShadow = true;
      tower.add(bollard);

      const backCableGeo = buildTubeAlongPoints(
        [
          new THREE.Vector3(side * railOffset, towerHeightAboveDeck, 0),
          new THREE.Vector3(side * spread, approachDy + 0.2, backZ),
        ],
        0.065,
        5
      );
      disposables.push(backCableGeo);
      const backCable = new THREE.Mesh(backCableGeo, ropeMat);
      backCable.castShadow = true;
      tower.add(backCable);
    }

    tower.add(postL, postR, header, sill, sadL, sadR);

    // Hanging iron-capped bridge portal lantern suspended beneath the tower cross-header
    const lanternSide = -1;
    const lx = lanternSide * (railOffset - 0.52);
    const ly = towerHeightAboveDeck - 0.36;
    const lanternGlass = new THREE.Mesh(towerLanternGlassGeo, lanternFlameMat);
    lanternGlass.position.set(lx, ly, 0);
    const lanternCap = new THREE.Mesh(towerLanternCageGeo, ironMat);
    lanternCap.position.y = 0.12;
    lanternGlass.add(lanternCap);
    tower.add(lanternGlass);

    const worldLantern = new THREE.Vector3(lx, ly, 0)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
      .add(tower.position);
    lanternPositions.push(worldLantern);

    bridgeGroup.add(tower);
  }

  parent.add(bridgeGroup);
  return bridgeGroup;
}

/**
 * Builds a monumental wind-carved Natural Sandstone Arch Bridge (like Devil's Bridge / Landscape Arch):
 * - Smoothly rideable weathered slickrock + dusty trail top surface matching `getSurfaceInfo`
 * - Deep flared cliff-root buttresses at both abutments opening into a soaring vaulted stone arch window
 */
function buildNaturalSandstoneArch(
  path: CanyonPath,
  br: BridgeDef,
  rockMaterial: THREE.MeshStandardMaterial,
  parent: THREE.Group,
  disposables: { dispose: () => void }[]
): THREE.Mesh {
  const rings = 56;
  // Closed cross-section loop of 14 vertices around the wind-carved sandstone arch rib:
  // organic stepped rocky ledges along both outer shoulders + bare weathered slickrock top with only a faint sandy center track!
  const profileCols = 14;
  const positions = new Float32Array((rings + 1) * profileCols * 3);
  const trailInfos = new Float32Array((rings + 1) * profileCols * 2);
  const geoMetas = new Float32Array((rings + 1) * profileCols * 3);
  const indices: number[] = [];

  // Trim cliff-seat padding at open-air jump lips so broken-arch approach/catch stubs terminate cleanly at the kicker/landing!
  const abutsJumpLanding = path.jumpCrossings.some(
    (jc) => jc.branch === br.branch && Math.abs(br.sStart - jc.sLand) <= 2.5
  );
  const abutsJumpTakeoff = path.jumpCrossings.some(
    (jc) => jc.branch === br.branch && Math.abs(br.sEnd - jc.sTakeoff) <= 2.5
  );
  const sPadStart = abutsJumpLanding ? br.sStart - 0.25 : br.sStart - 3.5;
  const sPadEnd = abutsJumpTakeoff ? br.sEnd + 0.25 : br.sEnd + 3.5;

  for (let r = 0; r <= rings; r++) {
    const u = r / rings;
    const s = sPadStart + u * (sPadEnd - sPadStart);
    const ps = path.samplePath(s, br.branch);
    const archU = Math.max(0, Math.min(1, (s - br.sStart) / (br.sEnd - br.sStart)));

    const hw = ps.halfWidth;
    const windowOpen = Math.pow(Math.sin(Math.PI * archU), 0.72);
    const ribDepth = 25.0 - windowOpen * 21.0;
    const lowerWidthScale = 1.52 - windowOpen * 0.38;

    // Organic craggy rock shoulder & flank relief so arch silhouette looks wind-sculpted, never straight-edged!
    const lipCragL = path.noise.fbm2D(s * 0.22, 8.1, 2) * 0.62;
    const lipCragR = path.noise.fbm2D(s * 0.22, 24.5, 2) * 0.62;
    const curbL = Math.max(-0.22, path.noise.noise2D(s * 0.28, 3.3) * 0.26);
    const curbR = Math.max(-0.22, path.noise.noise2D(s * 0.28, 17.9) * 0.26);
    const flankCragL = path.noise.noise2D(s * 0.16, 4.2) * 0.95;
    const flankCragR = path.noise.noise2D(s * 0.16, 19.7) * 0.95;
    const bellyCrag = path.noise.noise2D(s * 0.12, 31.4) * 1.05 * windowOpen;

    const ptsLocal: { d: number; dy: number; lat: number; onTop: number }[] = [
      // Craggy left sandstone shoulder shelf outside the tire line
      { d: -(hw + 0.42 + Math.max(0, lipCragL)), dy: -0.24 + curbL, lat: -1.1, onTop: 0.0 },
      { d: -hw * 0.78 + lipCragL * 0.18, dy: -0.08 + curbL * 0.35, lat: -0.82, onTop: 0.05 },
      // Rideable slickrock + faint dusty center track (matches getSurfaceInfo height!)
      { d: -hw * 0.30, dy: -0.015, lat: -0.28, onTop: 0.38 },
      { d: hw * 0.30, dy: -0.015, lat: 0.28, onTop: 0.38 },
      // Craggy right sandstone shoulder shelf
      { d: hw * 0.78 + lipCragR * 0.18, dy: -0.08 + curbR * 0.35, lat: 0.82, onTop: 0.05 },
      { d: hw + 0.42 + Math.max(0, lipCragR), dy: -0.24 + curbR, lat: 1.1, onTop: 0.0 },
      // Right fractured rock face of arch
      { d: hw + 0.85 + flankCragR * 0.55, dy: -1.35, lat: 1.2, onTop: 0.0 },
      { d: hw * lowerWidthScale + 1.05 + flankCragR, dy: -ribDepth * 0.48, lat: 1.2, onTop: 0.0 },
      { d: hw * lowerWidthScale * 0.72 + flankCragR * 0.65, dy: -ribDepth * 0.88 + bellyCrag, lat: 1.2, onTop: 0.0 },
      // Vaulted arch underside soffit
      { d: hw * 0.25, dy: -ribDepth + bellyCrag, lat: 1.2, onTop: 0.0 },
      { d: -hw * 0.25, dy: -ribDepth + bellyCrag, lat: -1.2, onTop: 0.0 },
      // Left fractured rock face of arch
      { d: -hw * lowerWidthScale * 0.72 + flankCragL * 0.65, dy: -ribDepth * 0.88 + bellyCrag, lat: -1.2, onTop: 0.0 },
      { d: -hw * lowerWidthScale - 1.05 + flankCragL, dy: -ribDepth * 0.48, lat: -1.2, onTop: 0.0 },
      { d: -(hw + 0.85) + flankCragL * 0.55, dy: -1.35, lat: -1.2, onTop: 0.0 },
    ];

    for (let c = 0; c < profileCols; c++) {
      const lp = ptsLocal[c];
      const idx = r * profileCols + c;
      positions[idx * 3] = ps.trailPos.x + ps.right2D.x * lp.d;
      positions[idx * 3 + 1] = ps.ledgeY + lp.dy;
      positions[idx * 3 + 2] = ps.trailPos.z + ps.right2D.z * lp.d;

      trailInfos[idx * 2] = lp.lat;
      trailInfos[idx * 2 + 1] = lp.onTop;
      // Underside vault gets subtle alcove ambient occlusion
      geoMetas[idx * 3] = 0.0;
      geoMetas[idx * 3 + 1] = 0.0;
      geoMetas[idx * 3 + 2] = lp.dy < -ribDepth * 0.6 ? 0.34 : 0.0;
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let c = 0; c < profileCols; c++) {
      const cNext = (c + 1) % profileCols;
      const a = r * profileCols + c;
      const b = r * profileCols + cNext;
      const d = (r + 1) * profileCols + c;
      const e = (r + 1) * profileCols + cNext;
      indices.push(a, b, d, b, e, d);
    }
  }
  // Cap both ends of the sandstone arch tube so open rock ribs never expose hollow interiors
  const endRing = rings * profileCols;
  for (let c = 1; c < profileCols - 1; c++) {
    indices.push(0, c + 1, c);
    indices.push(endRing, endRing + c, endRing + c + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trailInfos, 2));
  geo.setAttribute('aGeoMeta', new THREE.BufferAttribute(geoMetas, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  disposables.push(geo);

  const archMesh = new THREE.Mesh(geo, rockMaterial);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;
  parent.add(archMesh);
  return archMesh;
}

/**
 * Places a rustic Y-junction trailhead signpost & stacked sandstone cairn at `forkZone.sSplitDecision`
 * so riders clearly see the main cliff-ledge route on the left and the bridge shortcut peeling right.
 */
function buildForkJunctionSignpost(
  path: CanyonPath,
  fz: CanyonPath['forkZone'],
  rockMaterial: THREE.MeshStandardMaterial,
  timberMat: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  parent: THREE.Group,
  disposables: { dispose: () => void }[]
): THREE.Group {
  const sSign = fz.sSplitDecision - 10.0;
  const psMain = path.samplePath(sSign, 'main');
  const fSide = fz.forkSide ?? 1;

  // Anchor the Y-junction cairn & signpost cleanly on the opposite shoulder of the fork peel
  const shoulderD = -fSide * (psMain.halfWidth + 0.68);
  const midX = psMain.trailPos.x + psMain.right2D.x * shoulderD;
  const midZ = psMain.trailPos.z + psMain.right2D.z * shoulderD;
  const baseY = psMain.ledgeY;
  const yaw = Math.atan2(-psMain.tangent2D.x, -psMain.tangent2D.z);

  const forkGroup = new THREE.Group();
  forkGroup.position.set(midX, baseY, midZ);
  forkGroup.rotation.y = yaw;

  const altLabel =
    path.circuitArchetype === 'mesa_ring'
      ? 'MESA TUNNEL'
      : path.circuitArchetype === 'stunt_bowl'
        ? 'SKY LINE'
        : fz.kind === 'tunnel_shortcut'
          ? 'CLIFF TUNNEL'
          : fz.kind === 'double_cross'
            ? 'LOOP LINE'
            : fz.kind === 'long_duel'
              ? 'DUEL LINE'
              : 'HIGH LINE';
  const mainLabel = path.circuitArchetype === 'stunt_bowl' ? 'GROOVE' : 'LEDGE';
  const mainBoardTex = createArrowBoardTexture(mainLabel, '#b47824', -fSide as -1 | 1);
  const altBoardTex = createArrowBoardTexture(altLabel, '#b83c1c', fSide);
  const boardMainMat = new THREE.MeshStandardMaterial({ map: mainBoardTex, roughness: 0.72 });
  const boardAltMat = new THREE.MeshStandardMaterial({ map: altBoardTex, roughness: 0.72 });
  applyCanyonAerialHaze(boardMainMat, uniforms, 'fork-sign-main');
  applyCanyonAerialHaze(boardAltMat, uniforms, 'fork-sign-alt');
  disposables.push(mainBoardTex, altBoardTex, boardMainMat, boardAltMat);

  // Stacked sandstone cairn base
  for (let k = 0; k < 3; k++) {
    const r = 0.56 - k * 0.13;
    const h = 0.34 - k * 0.04;
    const cGeo = new THREE.CylinderGeometry(r * 0.85, r, h, 7);
    const cnt = cGeo.attributes.position.count;
    cGeo.setAttribute('aTrailInfo', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
    cGeo.setAttribute('aGeoMeta', new THREE.BufferAttribute(new Float32Array(cnt * 3), 3));
    disposables.push(cGeo);
    const stone = new THREE.Mesh(cGeo, rockMaterial);
    stone.position.y = 0.16 + k * 0.30;
    stone.rotation.y = k * 0.9;
    stone.castShadow = true;
    stone.receiveShadow = true;
    forkGroup.add(stone);
  }

  // Tall weathered timber signpost mast + two directional arrow boards
  const mastGeo = new THREE.CylinderGeometry(0.11, 0.14, 3.3, 7);
  const arrowGeo = new THREE.BoxGeometry(1.25, 0.40, 0.10);
  disposables.push(mastGeo, arrowGeo);

  const mast = new THREE.Mesh(mastGeo, timberMat);
  mast.position.y = 1.65;
  mast.castShadow = true;

  // Upper board pointing toward the diverging gorge bridge!
  const signAlt = new THREE.Mesh(arrowGeo, boardAltMat);
  signAlt.position.set(0.32 * fSide, 2.86, 0);
  signAlt.rotation.y = -0.24 * fSide;
  signAlt.castShadow = true;

  // Lower board pointing ahead along the canyon cliff ledge
  const signMain = new THREE.Mesh(arrowGeo, boardMainMat);
  signMain.position.set(-0.24 * fSide, 2.34, 0);
  signMain.rotation.y = 0.18 * fSide;
  signMain.castShadow = true;

  forkGroup.add(mast, signAlt, signMain);
  parent.add(forkGroup);
  return forkGroup;
}
