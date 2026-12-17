import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '../core/SeededRandom';
import { applyCanyonAerialHaze, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { createFlameMaterial, createGlowTexture } from './BanditCamp';
import type { CanyonPath } from './CanyonPath';
import { TUNNEL_DARKNESS } from './CanyonTerrainKernel';
import type { HallDef } from './RunLayout';

export interface MoriaHallResult {
  group: THREE.Group;
  roofGroup: THREE.Group;
  lanternPositions: THREE.Vector3[];
  dispose: () => void;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates the colossal sculpted cavern enclosure for a Moria mountain hall:
 * flares smoothly from the carved fortress mouth into a ~60m-wide, ~42m-tall pointed Gothic/Dwarven
 * subterranean vault with recessed two-tier gallery walls, deep chasm floor, and high ceiling skylight fissures.
 */
function buildHallCavernShell(path: CanyonPath, hall: HallDef): {
  geo: THREE.BufferGeometry;
  skylightS: number[];
} {
  const span = hall.sEnd - hall.sStart;
  const rowStep = 2.4;
  const rows = Math.max(16, Math.ceil(span / rowStep) + 1);
  const step = span / (rows - 1);
  const { noise } = path;
  const W = hall.cavernHalfWidth; // ~28..33m each side (~60m total width!)
  const H = hall.vaultHeight; // ~39..44m tall!

  // Normalized symmetric cross-section points from deep left abyss floor up left stepped gallery wall,
  // across the pointed vaulted ceiling peak, down right stepped gallery wall to right abyss floor.
  // [latFrac (-1..1 of effective half-width), heightFrac (0..1 of effective vault height, negative = abyss meters)]
  const innerSpec: readonly [number, number][] = [
    [-1.0, -28], // 0: left abyss wall foot
    [-1.0, 0.0], // 1: left lower gallery floor level
    [-1.0, 0.30], // 2: left lower gallery wall top
    [-0.92, 0.33], // 3: left upper gallery setback ledge
    [-0.95, 0.66], // 4: left upper arcade wall top
    [-0.78, 0.84], // 5: left lower vault shoulder
    [-0.44, 0.95], // 6: left upper vault rib
    [-0.14, 0.995], // 7: left skylight lip
    [0.0, 1.0], // 8: pointed vault apex
    [0.14, 0.995], // 9: right skylight lip
    [0.44, 0.95], // 10: right upper vault rib
    [0.78, 0.84], // 11: right lower vault shoulder
    [0.95, 0.66], // 12: right upper arcade wall top
    [0.92, 0.33], // 13: right upper gallery setback ledge
    [1.0, 0.30], // 14: right lower gallery wall top
    [1.0, 0.0], // 15: right lower gallery floor level
    [1.0, -28], // 16: right abyss wall foot
  ];

  // Outer mountain rock collar wrapping outside the cavern shell (thickened at portals to seal cliff seams)
  const outerSpec: readonly [number, number][] = [
    [-1.18, -32],
    [-1.22, -4.0],
    [-1.24, 0.32],
    [-1.20, 0.42],
    [-1.18, 0.74],
    [-0.98, 0.94],
    [-0.56, 1.08],
    [-0.18, 1.15],
    [0.0, 1.18],
    [0.18, 1.15],
    [0.56, 1.08],
    [0.98, 0.94],
    [1.18, 0.74],
    [1.20, 0.42],
    [1.24, 0.32],
    [1.22, -4.0],
    [1.18, -32],
  ];

  const cols = innerSpec.length;
  // Rare high cathedral skylight fissures along the 42m vault crown (cols 7..8)
  const skylightOffsets: number[] = [];
  const holeLen = 7.5;
  for (let at = 36; at + holeLen < span - 32; at += 56) {
    skylightOffsets.push(at);
  }
  const skylightS = skylightOffsets.map((at) => hall.sStart + at + holeLen * 0.5);

  const isHole = (row: number, col: number): boolean => {
    if (col < 7 || col >= 9 || row < 0 || row >= rows - 1) return false;
    const at = (row + 0.5) * step;
    return skylightOffsets.some((o) => at >= o && at < o + holeLen);
  };

  const evalPt = (spec: readonly [number, number][], row: number, col: number, outer: boolean): THREE.Vector3 => {
    const s = hall.sStart + row * step;
    const ps = path.samplePath(s, 'main');
    const distFromEnd = Math.min(s - hall.sStart, hall.sEnd - s);
    // Smoothly expand from the ~12m-halfWidth monumental gatehouse into the colossal 30m-halfWidth cavern!
    const expand = smoothstep(2.0, 22.0, distFromEnd);
    const gateHW = 11.4;
    const gateH = 19.5;
    const effHW = gateHW + (W - gateHW) * expand;
    const effH = gateH + (H - gateH) * expand;

    const [latF, hF] = spec[col];
    const rough = noise.fbm2D(s * 0.08 + (outer ? 40 : 0), col * 0.6 + hall.sStart * 0.05, 3);
    const chunk = Math.abs(noise.noise2D(s * 0.24, col * 1.15 + (outer ? 17 : 0)));
    const push = outer ? (rough * 3.4 + chunk * 2.2) : Math.max(0, rough * 0.85 + chunk * 0.55);

    const endCollar = outer && (row <= 2 || row >= rows - 3) ? 4.5 : 0;
    const latSign = Math.sign(latF);
    const d = latF * effHW + latSign * (push + endCollar);
    let yOff = hF < 0 ? hF * (0.35 + 0.65 * expand) : hF * effH;
    if (hF > 0.45) yOff += push * 0.7 + endCollar * 0.6;

    return new THREE.Vector3(
      ps.trailPos.x + ps.right2D.x * d,
      ps.ledgeY + yOff,
      ps.trailPos.z + ps.right2D.z * d
    );
  };

  const positions: number[] = [];
  const meta: number[] = [];
  const triangle = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, dark: number) => {
    const sunDark = Math.min(0.92, dark * 1.18);
    for (const p of [a, b, c]) {
      positions.push(p.x, p.y, p.z);
      meta.push(0, sunDark, dark);
    }
  };
  // Counter-clockwise winding for inward-facing cavern walls/vault/floor and outward-facing outer mountain collar
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, dark: number) => {
    triangle(a, c, b, dark);
    triangle(c, d, b, dark);
  };

  const inner = Array.from({ length: rows }, (_, r) => innerSpec.map((_, c) => evalPt(innerSpec, r, c, false)));
  const outer = Array.from({ length: rows }, (_, r) => outerSpec.map((_, c) => evalPt(outerSpec, r, c, true)));

  for (let r = 0; r < rows - 1; r++) {
    const dark = Math.min(0.92, TUNNEL_DARKNESS * 1.08 * path.tunnelCover(hall.sStart + (r + 0.5) * step, 'main'));
    for (let c = 0; c < cols - 1; c++) {
      if (isHole(r, c)) {
        if (!isHole(r - 1, c)) face(outer[r][c], inner[r][c], outer[r][c + 1], inner[r][c + 1], 0.35);
        if (!isHole(r + 1, c)) face(inner[r + 1][c], outer[r + 1][c], inner[r + 1][c + 1], outer[r + 1][c + 1], 0.35);
        if (!isHole(r, c - 1)) face(inner[r][c], outer[r][c], inner[r + 1][c], outer[r + 1][c], 0.35);
        if (!isHole(r, c + 1)) face(outer[r][c + 1], inner[r][c + 1], outer[r + 1][c + 1], inner[r + 1][c + 1], 0.35);
        continue;
      }
      // Inner cavern surface faces inward toward the rider
      face(inner[r][c], inner[r][c + 1], inner[r + 1][c], inner[r + 1][c + 1], dark);
      // Outer mountain shell faces outward
      face(outer[r][c + 1], outer[r][c], outer[r + 1][c + 1], outer[r + 1][c], 0);
    }
    // Seal the deep subterranean bottom floor across the full 60m cavern width (y = -28m)
    face(inner[r][cols - 1], inner[r][0], inner[r + 1][cols - 1], inner[r + 1][0], 0.95);
  }
  // Cap entry & exit mouth faces cleanly
  for (let c = 0; c < cols - 1; c++) {
    const end = rows - 1;
    face(outer[0][c], outer[0][c + 1], inner[0][c], inner[0][c + 1], 0.22);
    face(inner[end][c], inner[end][c + 1], outer[end][c], outer[end][c + 1], 0.22);
  }

  const geo = new THREE.BufferGeometry();
  const count = positions.length / 3;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const trailInfo = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) trailInfo[i * 2] = -1.2;
  geo.setAttribute('aTrailInfo', new THREE.BufferAttribute(trailInfo, 2));
  geo.setAttribute('aGeoMeta', new THREE.Float32BufferAttribute(meta, 3));
  const bounce = new Int8Array(count * 4);
  for (let i = 0; i < count; i++) bounce[i * 4 + 3] = -127;
  geo.setAttribute('aBounce', new THREE.BufferAttribute(bounce, 4, true));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return { geo, skylightS };
}

/** Atmospheric subterranean chasm mist + distant forge-ember glow hovering deep below the Chasm Bridge. */
function createChasmMistMaterial(uniforms: CanyonShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      void main() {
        vec2 p = vec2(vUv.x * 6.0, vUv.y * 14.0);
        float m1 = noise(p + vec2(uTime * 0.14, -uTime * 0.22));
        float m2 = noise(p * 2.1 - vec2(uTime * 0.19, uTime * 0.12));
        float mist = m1 * 0.65 + m2 * 0.35;
        float rift = smoothstep(0.62, 0.88, noise(vec2(vUv.x * 4.5, vUv.y * 9.0 + uTime * 0.08)));
        float edgeFade = smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(0.86, 1.0, vUv.x))
                       * smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
        vec3 coldAbyss = vec3(0.04, 0.07, 0.12);
        vec3 deepEmber = vec3(0.45, 0.14, 0.04);
        vec3 col = mix(coldAbyss, deepEmber, rift * 0.55) * (0.65 + mist * 0.75);
        gl_FragColor = vec4(col, edgeFade * (0.48 + mist * 0.34));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createVaultShaftGeometry(
  top: THREE.Vector3,
  lean: THREE.Vector3,
  color: THREE.Color,
  strength: number,
  length: number
): THREE.BufferGeometry {
  const sides = 14;
  const rings = 6;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const radius = 2.8 + 4.4 * t;
    const light = strength * Math.pow(1 - t, 1.25);
    for (let k = 0; k <= sides; k++) {
      const angle = (k / sides) * Math.PI * 2;
      positions.push(
        top.x + lean.x * t + Math.cos(angle) * radius,
        top.y - length * t,
        top.z + lean.z * t + Math.sin(angle) * radius
      );
      colors.push(color.r * light, color.g * light, color.b * light);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < sides; k++) {
      const a = r * (sides + 1) + k;
      indices.push(a, a + 1, a + sides + 1, a + 1, a + sides + 2, a + sides + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createVaultShaftMaterial(uniforms: CanyonShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uCloudSunScale: uniforms.uCloudSunScale },
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vLight;
      varying vec3 vNormalW;
      varying vec3 vToCamera;
      void main() {
        vLight = color;
        vNormalW = normal;
        vToCamera = cameraPosition - position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uCloudSunScale;
      varying vec3 vLight;
      varying vec3 vNormalW;
      varying vec3 vToCamera;
      void main() {
        float facing = abs(dot(normalize(vNormalW), normalize(vToCamera)));
        float nearFade = smoothstep(1.5, 11.0, length(vToCamera));
        float cloudMod = mix(0.35, 1.0, clamp(uCloudSunScale, 0.0, 1.0));
        gl_FragColor = vec4(vLight * facing * facing * nearFade * cloudMod, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Builds an entire multi-chamber colossal ancient Moria mountain hall complex:
 *  - 60m-wide, 42m-tall pointed vaulted subterranean cavern enclosure
 *  - Monumental Khazad-dum fortress gatehouses with watch-pylons & giant fire cauldrons
 *  - 4 rows of titanic fluted columns (inner nave + outer misty abyss colonnades) with longitudinal & cross vault arches
 *  - Two-tier outer carved stone wall galleries & upper arched balconies
 *  - Chamber II elevated carved stone viaduct bridge over a glowing 26m subterranean chasm
 *  - Overhead soaring stone sky-bridges & giant chained wrought-iron fire chandeliers
 *  - Chamber III colossal 17m carved Dwarven sentinel monolith statues cradling fire bowls
 */
export function buildMoriaHall(
  path: CanyonPath,
  hall: HallDef,
  rockMaterial: THREE.Material,
  uniforms: CanyonShaderUniforms
): MoriaHallResult {
  const group = new THREE.Group();
  const roofGroup = new THREE.Group();
  group.add(roofGroup);

  const lanternPositions: THREE.Vector3[] = [];
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const hazed = (params: THREE.MeshStandardMaterialParameters) => {
    const mat = track(new THREE.MeshStandardMaterial(params));
    applyCanyonAerialHaze(mat, uniforms);
    return mat;
  };

  const rng = new SeededRandom(`${path.seed}-moria-hall-${Math.round(hall.sStart)}`);
  const baseTone = path.theme.groundBounceColor.clone().lerp(new THREE.Color(0.24, 0.26, 0.30), 0.78);

  const stoneMat = hazed({
    map: uniforms.uCliffDiff.value,
    normalMap: uniforms.uCliffNor.value,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: uniforms.uCliffArm.value,
    color: baseTone.clone().multiplyScalar(1.32),
    roughness: 0.86,
  });
  const trimStoneMat = hazed({
    map: uniforms.uCliffDiff.value,
    normalMap: uniforms.uCliffNor.value,
    normalScale: new THREE.Vector2(0.85, 0.85),
    color: baseTone.clone().multiplyScalar(0.84),
    roughness: 0.90,
  });
  const statueMat = hazed({
    map: uniforms.uCliffDiff.value,
    normalMap: uniforms.uCliffNor.value,
    normalScale: new THREE.Vector2(1.1, 1.1),
    color: baseTone.clone().lerp(new THREE.Color(0.32, 0.33, 0.36), 0.5).multiplyScalar(1.45),
    roughness: 0.82,
  });
  const ironMat = hazed({ color: 0x1e1a18, roughness: 0.48, metalness: 0.85 });
  const emberMat = hazed({ color: 0xffa642, emissive: 0xff6210, emissiveIntensity: 4.2, roughness: 0.35 });
  const flameMat = track(createFlameMaterial(uniforms));
  const glowTex = track(createGlowTexture([255, 175, 82]));
  const glowMat = track(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffb866,
      opacity: 0.56,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const chandelierGlowMat = track(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffaa52,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  // 1. Colossal 60m-wide, 42m-tall vaulted subterranean cavern shell
  const { geo: shellGeo, skylightS } = buildHallCavernShell(path, hall);
  const shellMesh = new THREE.Mesh(track(shellGeo), rockMaterial);
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  roofGroup.add(shellMesh);

  // Merged geometry buckets (keeps entire 450m Moria complex under ~8 draw calls!)
  const lowerStone: THREE.BufferGeometry[] = [];
  const upperStone: THREE.BufferGeometry[] = [];
  const lowerTrim: THREE.BufferGeometry[] = [];
  const upperTrim: THREE.BufferGeometry[] = [];
  const statueParts: THREE.BufferGeometry[] = [];
  const lowerIron: THREE.BufferGeometry[] = [];
  const upperIron: THREE.BufferGeometry[] = [];
  const lowerEmber: THREE.BufferGeometry[] = [];
  const upperEmber: THREE.BufferGeometry[] = [];

  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  const flameGeo = track(new THREE.PlaneGeometry(1.35, 2.25).translate(0, 1.05, 0));
  const bigFlameGeo = track(new THREE.PlaneGeometry(2.1, 3.4).translate(0, 1.6, 0));

  const frameAt = (s: number, d = 0, yOff = 0, pitchSlope = false): THREE.Matrix4 => {
    const ps = path.samplePath(s, 'main');
    const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const q = pitchSlope
      ? new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.atan(ps.slopeTan), yaw, 0, 'YXZ'))
      : new THREE.Quaternion().setFromAxisAngle(up, yaw);
    return new THREE.Matrix4().compose(path.toWorld(s, d, ps.ledgeY + yOff), q, one);
  };

  const addBox = (
    bucket: THREE.BufferGeometry[],
    frame: THREE.Matrix4,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
    rz = 0
  ) => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx !== 0) g.rotateX(rx);
    if (ry !== 0) g.rotateY(ry);
    if (rz !== 0) g.rotateZ(rz);
    g.translate(x, y, z).applyMatrix4(frame);
    bucket.push(g);
  };

  const addFire = (
    worldPos: THREE.Vector3,
    target: THREE.Group,
    haloScale: number,
    big = false,
    addLight = true,
    mat = glowMat
  ) => {
    const flame = new THREE.Mesh(big ? bigFlameGeo : flameGeo, flameMat);
    flame.position.copy(worldPos);
    flame.userData.nonBlocking = true;
    flame.userData.skipFarCascade = true;
    flame.renderOrder = 4;
    target.add(flame);

    const halo = new THREE.Sprite(mat);
    halo.position.copy(worldPos).y += big ? 1.1 : 0.7;
    halo.scale.setScalar(haloScale);
    halo.userData.nonBlocking = true;
    halo.userData.skipFarCascade = true;
    target.add(halo);
    if (addLight) lanternPositions.push(halo.position.clone());
  };

  const W = hall.cavernHalfWidth;
  const H = hall.vaultHeight;

  // =========================================================================
  // 2. MONUMENTAL FORTRESS GATEHOUSES (Entry & Exit)
  // =========================================================================
  for (const sGate of [hall.sStart + 1.2, hall.sEnd - 1.2]) {
    const gf = frameAt(sGate, 0, 0);
    const gateSpan = 11.2;
    for (const side of [-1, 1]) {
      const px = side * (gateSpan + 1.8);
      // Towering 28m stepped watch-pylons framing the mountain mouth
      addBox(lowerStone, gf, 4.4, 12.0, 5.2, px, 5.5, 0);
      addBox(lowerTrim, gf, 5.2, 2.2, 5.8, px, 1.0, 0);
      addBox(upperStone, gf, 4.0, 16.5, 4.8, px, 19.5, 0);
      addBox(upperTrim, gf, 5.0, 1.8, 5.4, px, 16.8, 0);
      addBox(upperTrim, gf, 4.8, 2.0, 5.4, px, 27.6, 0);
      // Stepped inner portal corbels angling inward into a dramatic pointed Dwarven doorway
      addBox(upperTrim, gf, 3.6, 4.4, 4.2, side * (gateSpan - 1.1), 15.6, 0, 0, 0, -side * 0.42);
      // Giant roaring gatehouse flame cauldron
      const cx = side * (gateSpan - 0.6);
      addBox(lowerTrim, gf, 2.2, 2.4, 2.2, cx, 1.2, 0);
      lowerIron.push(new THREE.CylinderGeometry(1.05, 0.58, 0.85, 8).translate(cx, 2.75, 0).applyMatrix4(gf));
      lowerEmber.push(new THREE.CylinderGeometry(0.88, 0.72, 0.25, 8).translate(cx, 3.12, 0).applyMatrix4(gf));
      const psG = path.samplePath(sGate, 'main');
      addFire(path.toWorld(sGate, cx, psG.ledgeY + 3.1), group, 12.0, true, true);
    }
    // Triple-stepped monumental lintel architrave + central keystone monolith + brow battlements
    addBox(upperStone, gf, gateSpan * 2 + 8.0, 4.2, 5.0, 0, 20.6, 0);
    addBox(upperTrim, gf, gateSpan * 2 + 5.6, 1.8, 5.6, 0, 18.2, 0);
    addBox(upperTrim, gf, 3.6, 5.4, 6.0, 0, 20.4, 0);
    for (let bx = -gateSpan; bx <= gateSpan; bx += 3.2) {
      addBox(upperTrim, gf, 1.5, 2.0, 1.8, bx, 23.6, 1.6);
      addBox(upperTrim, gf, 1.5, 2.0, 1.8, bx, 23.6, -1.6);
    }
  }

  // =========================================================================
  // 3. CHAMBERS I & III: CARVED SIDE BALUSTRADES & SUNKEN OUTER GALLERY FLOORS
  // =========================================================================
  const buildSideBalustrades = (sA: number, sB: number, floorHW: number) => {
    const segStep = 6.0;
    for (let s = sA; s < sB; s += segStep) {
      const mid = Math.min(sB, s + segStep * 0.5);
      const len = Math.min(segStep, sB - s) + 0.15;
      const f = frameAt(mid, 0, 0, true);
      for (const side of [-1, 1]) {
        // Carved stone balustrade kerb at the rideable edge
        addBox(lowerTrim, f, 0.72, 1.15, len, side * (floorHW + 0.55), 0.45, 0);
        // Periodic carved stone crenellation pier along the balustrade
        if (Math.round(s / segStep) % 2 === 0) {
          addBox(lowerStone, f, 1.05, 1.85, 1.15, side * (floorHW + 0.58), 0.85, 0);
        }
        // Stepped recessed outer subterranean gallery floor stretching from balustrade out to outer walls!
        const outerSpan = Math.max(4, W - floorHW - 1.0);
        addBox(lowerStone, f, outerSpan, 0.8, len + 0.2, side * (floorHW + 0.9 + outerSpan * 0.5), -1.6, 0);
      }
    }
  };
  buildSideBalustrades(hall.sStart + 6, hall.chasmStart - 6, 10.4);
  buildSideBalustrades(hall.chasmEnd + 6, hall.sEnd - 6, 10.8);

  // =========================================================================
  // 4. CHAMBER II: THE BRIDGE OF KHAZAD-DUM (CARVED STONE VIADUCT OVER 26m ABYSS)
  // =========================================================================
  const chasmWashouts = path.layout.hazards.filter(
    (h) => h.kind === 'washout' && h.s >= hall.chasmStart - 2 && h.s <= hall.chasmEnd + 2
  );
  const deckStep = 2.0;
  for (let s = hall.chasmStart - 8; s <= hall.chasmEnd + 8; s += deckStep) {
    const ps = path.samplePath(s, 'main');
    const hw = Math.max(4.25, Math.min(10.8, ps.halfWidth));
    const activeGap = chasmWashouts.find((w) => Math.abs(s - w.s) < w.length * 0.5 - 0.15);
    const f = frameAt(s, 0, 0, true);

    let leftEdge = -hw - 0.25;
    let rightEdge = hw + 0.25;
    if (activeGap) {
      const gapMin = activeGap.d - activeGap.halfSpan + 0.12;
      const gapMax = activeGap.d + activeGap.halfSpan - 0.12;
      // Keep the intact side stone bridge rib!
      if (activeGap.d > 0) rightEdge = Math.min(rightEdge, gapMin);
      else leftEdge = Math.max(leftEdge, gapMax);
    }
    const deckW = rightEdge - leftEdge;
    if (deckW > 0.6) {
      const midD = (leftEdge + rightEdge) * 0.5;
      // Thick carved flagstone bridge roadway + bevelled underside arch beam
      addBox(lowerStone, f, deckW, 0.95, deckStep + 0.14, midD, -0.48, 0);
      addBox(lowerTrim, f, deckW + 0.3, 0.34, deckStep + 0.12, midD, -0.96, 0);
    }

    // Broken dwarf-stone parapet blocks along both edges of the chasm bridge (omitted on shattered gap side)
    if (s >= hall.chasmStart + 2 && s <= hall.chasmEnd - 2) {
      for (const side of [-1, 1]) {
        const edgeD = side * (hw + 0.1);
        if (activeGap && Math.abs(edgeD - activeGap.d) < activeGap.halfSpan + 0.2) continue;
        if (Math.round(s / deckStep) % 2 === 0) {
          addBox(lowerTrim, f, 0.42, 0.58, 1.35, edgeD, 0.26, 0);
        }
      }
    }
  }

  // Towering slender stone viaduct piers plunging -28m into the subterranean abyss every 16m + pointed under-arches
  let pierIdx = 0;
  for (let s = hall.chasmStart + 4; s <= hall.chasmEnd - 4; s += 16.0) {
    const f = frameAt(s, 0, 0);
    const ps = path.samplePath(s, 'main');
    const bridgeHW = 4.4;
    // Giant transverse viaduct pier descending 28m into the misty depths
    addBox(lowerStone, f, bridgeHW * 2 + 0.9, 28.0, 2.2, 0, -14.8, 0);
    addBox(lowerTrim, f, bridgeHW * 2 + 1.5, 1.4, 2.8, 0, -1.5, 0);
    // Pointed arch haunches spanning forward/back beneath the bridge roadway
    for (const dir of [-1, 1]) {
      addBox(lowerTrim, f, bridgeHW * 2 + 0.3, 6.5, 1.8, 0, -4.4, dir * 3.8, dir * 0.62, 0, 0);
    }
    // Bridge-edge pedestal fire braziers on alternating piers lighting the narrow viaduct!
    const bSide = pierIdx % 2 === 0 ? -1 : 1;
    const bx = bSide * (bridgeHW + 0.45);
    addBox(lowerTrim, f, 0.9, 1.85, 0.9, bx, 0.92, 0);
    lowerIron.push(new THREE.CylinderGeometry(0.5, 0.28, 0.42, 7).translate(bx, 2.02, 0).applyMatrix4(f));
    lowerEmber.push(new THREE.CylinderGeometry(0.4, 0.32, 0.14, 7).translate(bx, 2.2, 0).applyMatrix4(f));
    addFire(path.toWorld(s, bx, ps.ledgeY + 2.22), group, 9.5, false, true);
    pierIdx++;
  }

  // Subterranean glowing mist & deep forge-rift sheet hovering 19m below the Chasm Bridge across the 60m abyss!
  const mistRows = 16;
  const mistPos: number[] = [];
  const mistUvs: number[] = [];
  const mistIdx: number[] = [];
  const mistStart = hall.chasmStart - 16;
  const mistEnd = hall.chasmEnd + 16;
  for (let r = 0; r <= mistRows; r++) {
    const v = r / mistRows;
    const s = mistStart + v * (mistEnd - mistStart);
    const ps = path.samplePath(s, 'main');
    const yMist = ps.ledgeY - 19.5;
    for (let c = 0; c <= 1; c++) {
      const d = (c === 0 ? -1 : 1) * (W - 0.5);
      const wp = path.toWorld(s, d, yMist);
      mistPos.push(wp.x, wp.y, wp.z);
      mistUvs.push(c, v);
    }
  }
  for (let r = 0; r < mistRows; r++) {
    const a = r * 2;
    mistIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const mistGeo = track(new THREE.BufferGeometry());
  mistGeo.setAttribute('position', new THREE.Float32BufferAttribute(mistPos, 3));
  mistGeo.setAttribute('uv', new THREE.Float32BufferAttribute(mistUvs, 2));
  mistGeo.setIndex(mistIdx);
  const mistMesh = new THREE.Mesh(mistGeo, track(createChasmMistMaterial(uniforms)));
  mistMesh.userData.nonBlocking = true;
  mistMesh.userData.skipFarCascade = true;
  mistMesh.renderOrder = 3;
  group.add(mistMesh);

  // =========================================================================
  // 5. INNER NAVE PILLARS (MATCHING 'pillar' HAZARDS 1:1) + POINTED ARCADES + VAULT RIBS
  // =========================================================================
  const innerPillars = path.layout.hazards.filter(
    (h) => h.kind === 'pillar' && h.s >= hall.sStart - 2 && h.s <= hall.sEnd + 2
  );
  const seenRibs = new Set<number>();
  let innerBrazierIdx = 0;
  for (let i = 0; i < innerPillars.length; i++) {
    const p = innerPillars[i];
    const ps = path.samplePath(p.s, 'main');
    const pf = frameAt(p.s, p.d, 0);

    // Massive stepped Dwarven plinth + chamfered fluted lower column (stays visible in Top/Side cameras)
    addBox(lowerTrim, pf, 2.25, 1.0, 2.25, 0, 0.4, 0);
    addBox(lowerTrim, pf, 1.92, 0.65, 1.92, 0, 1.2, 0);
    addBox(lowerStone, pf, 1.55, 8.2, 1.55, 0, 5.4, 0);
    addBox(lowerTrim, pf, 1.78, 7.6, 0.48, 0, 5.4, 0);
    addBox(lowerTrim, pf, 0.48, 7.6, 1.78, 0, 5.4, 0);

    // Soaring upper column rising to 38m + carved ring-bands + flared multi-tier capital (roofGroup)
    addBox(upperStone, pf, 1.55, H - 11.5, 1.55, 0, 9.5 + (H - 11.5) * 0.5, 0);
    addBox(upperTrim, pf, 2.05, 0.85, 2.05, 0, 14.5, 0);
    addBox(upperTrim, pf, 2.05, 0.85, 2.05, 0, 25.0, 0);
    addBox(upperTrim, pf, 2.65, 1.35, 2.65, 0, H - 6.5, 0);
    addBox(upperTrim, pf, 3.25, 1.45, 3.25, 0, H - 5.1, 0);

    // Pointed longitudinal stone arcade arch connecting this pillar to the next pillar on the same side!
    const nextSameSide = innerPillars.find((q) => Math.sign(q.d) === Math.sign(p.d) && q.s > p.s + 10 && q.s < p.s + 30);
    if (nextSameSide) {
      const segLen = nextSameSide.s - p.s;
      const midF = frameAt((p.s + nextSameSide.s) * 0.5, p.d, 0);
      // High longitudinal architrave + twin angled Gothic arch ribs springing from y=16m up to y=23m
      addBox(upperStone, midF, 1.35, 2.2, segLen, 0, 24.5, 0);
      addBox(upperTrim, midF, 1.65, 0.75, segLen, 0, 23.2, 0);
      const ribLen = Math.hypot(segLen * 0.52, 6.2);
      const ribAng = Math.atan2(6.2, segLen * 0.52);
      addBox(upperTrim, midF, 1.1, 1.15, ribLen, 0, 19.6, -segLen * 0.25, ribAng, 0, 0);
      addBox(upperTrim, midF, 1.1, 1.15, ribLen, 0, 19.6, segLen * 0.25, -ribAng, 0, 0);
    }

    // Transverse pointed vault cross-rib soaring across the entire 60m cavern once per pillar pair
    const ribKey = Math.round(p.s);
    if (!seenRibs.has(ribKey)) {
      seenRibs.add(ribKey);
      const rf = frameAt(p.s, 0, 0);
      // Pointed central nave vault ribs springing from inner capitals up to the 41m peak!
      const naveSpan = Math.abs(p.d);
      const archLen = Math.hypot(naveSpan + 1.0, 9.5);
      const archAng = Math.atan2(9.5, naveSpan + 1.0);
      for (const side of [-1, 1]) {
        addBox(upperTrim, rf, archLen, 1.35, 1.35, side * (naveSpan * 0.5), H - 5.2, 0, 0, 0, -side * archAng);
        // Flying buttress arch leaping outward from inner pillar to outer 16.8m mega-pillar!
        const flySpan = 16.8 - naveSpan;
        const flyLen = Math.hypot(flySpan, 5.5);
        const flyAng = Math.atan2(5.5, flySpan);
        addBox(upperStone, rf, flyLen, 1.4, 1.25, side * (naveSpan + flySpan * 0.5), 25.5, 0, 0, 0, -side * flyAng);
      }
    }

    // Nave-facing wrought-iron fire brazier on alternating inner pillars
    const innerDir = p.d > 0 ? -1 : 1;
    if (innerBrazierIdx % 2 === (p.d > 0 ? 0 : 1)) {
      const bx = innerDir * 1.26;
      const by = 2.35;
      addBox(lowerIron, pf, 0.78, 0.14, 0.16, innerDir * 0.78, by - 0.34, 0);
      lowerIron.push(new THREE.CylinderGeometry(0.52, 0.28, 0.42, 7).translate(bx, by, 0).applyMatrix4(pf));
      lowerEmber.push(new THREE.CylinderGeometry(0.42, 0.34, 0.14, 7).translate(bx, by + 0.18, 0).applyMatrix4(pf));
      addFire(path.toWorld(p.s, p.d + bx, ps.ledgeY + by + 0.16), group, 9.5, false, true);
    }
    innerBrazierIdx++;
  }

  // =========================================================================
  // 6. OUTER TITANIC CAVERN MEGA-PILLARS & TWO-TIER ARCHED WALL GALLERIES (ALL 3 CHAMBERS!)
  // =========================================================================
  const outerColD = Math.min(W - 10.5, 17.2);
  const galleryWallD = W - 2.4;
  const outerPitch = 26.0;
  for (let s = hall.sStart + 24; s < hall.sEnd - 22; s += outerPitch) {
    const f = frameAt(s, 0, 0);
    const totalColH = H + 26.0; // plunges -27m into abyss floor, soars to +39m vault!
    for (const side of [-1, 1]) {
      const ox = side * outerColD;
      // Titanic 3.1m outer monolith column rising out of the misty abyss
      addBox(lowerStone, f, 3.0, 36.0, 3.0, ox, -9.0, 0);
      addBox(upperStone, f, 3.0, totalColH - 36.0, 3.0, ox, 9.0 + (totalColH - 36.0) * 0.5, 0);
      addBox(upperTrim, f, 3.9, 1.6, 3.9, ox, 13.5, 0);
      addBox(upperTrim, f, 4.1, 1.8, 4.1, ox, 27.0, 0);
      addBox(upperTrim, f, 4.6, 2.0, 4.6, ox, H - 5.5, 0);

      // Transverse upper stone vault beam bracing outer mega-pillar to outer cavern wall
      const wallSpan = galleryWallD - outerColD;
      addBox(upperStone, f, wallSpan + 2.0, 1.8, 1.8, side * (outerColD + wallSpan * 0.5), 14.0, 0);
      addBox(upperTrim, f, wallSpan + 2.0, 2.2, 2.0, side * (outerColD + wallSpan * 0.5), 27.5, 0);

      // Two-tier carved Dwarven wall gallery piers & upper balcony rail along the 30m outer cavern wall!
      const gx = side * galleryWallD;
      addBox(lowerStone, f, 2.8, 22.0, 3.2, gx, 3.0, 0);
      addBox(upperStone, f, 2.6, 20.0, 3.0, gx, 22.0, 0);
      addBox(upperTrim, f, 4.2, 1.6, outerPitch + 0.4, gx - side * 1.1, 13.8, 0);
      addBox(upperTrim, f, 0.7, 1.4, outerPitch + 0.4, gx - side * 2.9, 15.2, 0);
      // Giant upper blind arch lintel spanning between gallery wall piers
      addBox(upperTrim, f, 3.2, 2.4, outerPitch + 0.4, gx - side * 0.6, 26.8, 0);
    }
  }

  // =========================================================================
  // 7. OVERHEAD SOARING STONE SKY-BRIDGES & GIANT HANGING FIRE CHANDELIERS
  // =========================================================================
  let skyIdx = 0;
  for (let s = hall.sStart + 52; s < hall.sEnd - 44; s += 62) {
    const f = frameAt(s, 0, 0);
    const bridgeY = 17.5 + (skyIdx % 2) * 3.0;
    const spanW = galleryWallD * 2 + 2.0;
    // Perpendicular upper Dwarven walkway crossing high overhead from left gallery to right gallery!
    addBox(upperStone, f, spanW, 1.4, 4.2, 0, bridgeY, 0);
    addBox(upperTrim, f, spanW, 1.25, 0.48, 0, bridgeY + 1.2, 1.9);
    addBox(upperTrim, f, spanW, 1.25, 0.48, 0, bridgeY + 1.2, -1.9);
    // Pointed arched corbel braces beneath the overhead sky-bridge
    for (const side of [-1, 1]) {
      addBox(upperTrim, f, 9.5, 1.5, 3.4, side * 11.5, bridgeY - 2.6, 0, 0, 0, side * 0.34);
    }
    skyIdx++;
  }

  // Giant wrought-iron fire chandeliers hanging from the 42m vault along the grand central nave & Chasm Bridge!
  for (let s = hall.sStart + 38; s < hall.sEnd - 30; s += 46) {
    const ps = path.samplePath(s, 'main');
    const chanY = 13.5 + rng.range(-0.8, 1.4);
    const chainLen = Math.max(10, H - chanY - 1.2);
    const cf = frameAt(s, 0, chanY);

    // Heavy central suspension iron chain descending from the dark ceiling vault
    upperIron.push(new THREE.CylinderGeometry(0.14, 0.14, chainLen, 6).translate(0, chainLen * 0.5, 0).applyMatrix4(cf));
    // Giant 4.4m octagonal wrought-iron chandelier ring & cross-spokes
    const ringR = 2.25;
    const sides = 6;
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const mx = (Math.cos(a0) + Math.cos(a1)) * 0.5 * ringR;
      const mz = (Math.sin(a0) + Math.sin(a1)) * 0.5 * ringR;
      const segL = 2 * ringR * Math.sin(Math.PI / sides) + 0.12;
      addBox(upperIron, cf, segL, 0.24, 0.18, mx, 0, mz, 0, -((a0 + a1) * 0.5 + Math.PI * 0.5), 0);
      // Angled hanger strut from central ring hub down to rim
      const sx = Math.cos(a0) * ringR;
      const sz = Math.sin(a0) * ringR;
      addBox(upperIron, cf, 0.1, 3.2, 0.1, sx * 0.5, 1.45, sz * 0.5, Math.sin(a0) * 0.62, 0, -Math.cos(a0) * 0.62);
      // Fire bowl at each chandelier point
      upperIron.push(new THREE.CylinderGeometry(0.45, 0.22, 0.36, 6).translate(sx, 0.22, sz).applyMatrix4(cf));
      upperEmber.push(new THREE.CylinderGeometry(0.36, 0.28, 0.12, 6).translate(sx, 0.38, sz).applyMatrix4(cf));
    }
    // Blazing central fire cluster & wide warm chandelier halo lighting the nave & chasm below
    const worldChan = path.toWorld(s, 0, ps.ledgeY + chanY + 0.45);
    addFire(worldChan, roofGroup, 16.5, true, true, chandelierGlowMat);
  }

  // =========================================================================
  // 8. CHAMBER III: COLOSSAL 17m CARVED DWARVEN SENTINEL MONOLITH STATUES
  // =========================================================================
  for (let s = hall.chasmEnd + 20; s < hall.sEnd - 22; s += 30) {
    const ps = path.samplePath(s, 'main');
    for (const side of [-1, 1]) {
      const sd = side * 12.6;
      const faceIn = -side; // points inward toward central nave
      const sf = frameAt(s, sd, 0);
      // Stepped throne plinth
      addBox(lowerTrim, sf, 4.4, 2.8, 4.4, 0, 1.4, 0);
      addBox(statueParts, sf, 3.6, 1.4, 3.6, 0, 3.5, 0);
      // Colossal geometric angular cloaked torso & armored shoulders
      addBox(statueParts, sf, 3.1, 7.6, 3.4, 0, 8.0, 0);
      addBox(statueParts, sf, 2.6, 2.4, 4.8, 0, 11.4, 0);
      // Angular bearded/crowned Dwarven sentinel helm
      addBox(statueParts, sf, 2.2, 2.8, 2.2, faceIn * 0.15, 13.8, 0);
      addBox(lowerTrim, sf, 2.45, 1.1, 2.45, faceIn * 0.15, 15.6, 0);
      // Geometric beard slab & crown horns
      addBox(lowerTrim, sf, 0.75, 2.9, 1.65, faceIn * 1.25, 12.0, 0);
      // Outstretched angular stone arms cradling a roaring fire brazier facing the rider!
      addBox(statueParts, sf, 2.6, 1.1, 1.1, faceIn * 1.9, 9.2, 1.4);
      addBox(statueParts, sf, 2.6, 1.1, 1.1, faceIn * 1.9, 9.2, -1.4);
      lowerIron.push(new THREE.CylinderGeometry(0.95, 0.55, 0.72, 7).translate(faceIn * 2.8, 9.4, 0).applyMatrix4(sf));
      lowerEmber.push(new THREE.CylinderGeometry(0.78, 0.64, 0.22, 7).translate(faceIn * 2.8, 9.72, 0).applyMatrix4(sf));
      addFire(path.toWorld(s, sd + faceIn * 2.8, ps.ledgeY + 9.75), group, 11.5, true, true);
    }
  }

  // =========================================================================
  // 9. TALL 42m CATHEDRAL SUN-SHAFTS FROM VAULT CEILING FISSURES
  // =========================================================================
  const { theme } = path;
  const clearFactor = theme.weatherId === 'overcast' || theme.weatherId === 'monsoon' ? 0.3 : 1.0;
  const shaftStrength = 0.36 * clearFactor * Math.min(1, theme.sunLightIntensity / 4.1);
  const shaftMat = track(createVaultShaftMaterial(uniforms));
  for (const s of skylightS) {
    const ps = path.samplePath(s, 'main');
    const top = path.toWorld(s, rng.range(-1.2, 1.2), ps.ledgeY + H - 0.5);
    const lean = new THREE.Vector3(-theme.sunDir.x, 0, -theme.sunDir.z).multiplyScalar(
      H / Math.max(0.26, theme.sunDir.y)
    );
    if (lean.length() > W * 0.55) lean.setLength(W * 0.55);
    const shaft = new THREE.Mesh(
      track(createVaultShaftGeometry(top, lean, theme.sunShaftColor, shaftStrength, H + 4)),
      shaftMat
    );
    shaft.userData.nonBlocking = true;
    shaft.userData.skipFarCascade = true;
    shaft.renderOrder = 5;
    roofGroup.add(shaft);
  }

  const emitBatch = (
    parts: THREE.BufferGeometry[],
    mat: THREE.Material,
    target: THREE.Group,
    cast = true,
    nonBlocking = false
  ) => {
    if (parts.length === 0) return;
    const merged = track(mergeGeometries(parts)!);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (nonBlocking) mesh.userData.nonBlocking = true;
    target.add(mesh);
  };

  emitBatch(lowerStone, stoneMat, group, true, false);
  emitBatch(upperStone, stoneMat, roofGroup, true, false);
  emitBatch(lowerTrim, trimStoneMat, group, true, false);
  emitBatch(upperTrim, trimStoneMat, roofGroup, true, false);
  emitBatch(statueParts, statueMat, group, true, false);
  emitBatch(lowerIron, ironMat, group, false, true);
  emitBatch(upperIron, ironMat, roofGroup, false, true);
  emitBatch(lowerEmber, emberMat, group, false, true);
  emitBatch(upperEmber, emberMat, roofGroup, false, true);

  return {
    group,
    roofGroup,
    lanternPositions,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
