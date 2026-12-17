import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import {
  CANYON_AERIAL_HAZE_FRAG,
  CANYON_AERIAL_HAZE_PARS,
  CANYON_MACRO_PROBE_PARS,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';
import { CanyonPath, FORD_BANK, FORD_DEPTH } from './CanyonPath';
import type { FordDef } from './RunLayout';

/** Height of the fall above the trail, and how far the spill is drawn below it (m). */
export const FALL_HEIGHT = 34;
const SPILL_HEIGHT = 48;
const WATER_DEPTH = 0.2;
const MIST_PUFFS = 72;

const WATER_VERT = /* glsl */ `
attribute vec4 aFlow; // across -1..1, metres along the flow, 0 = falling / 1 = flowing over the trail, strength
attribute float aRun; // metres of water path from the rim to here
varying vec4 vFlow;
varying float vRun;
varying vec3 vCanyonWorldPos;
void main() {
  vFlow = aFlow;
  vRun = aRun;
  vCanyonWorldPos = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const WATER_FRAG = /* glsl */ `
uniform float uTime;
uniform float uFront;
uniform float uMud;
varying vec4 vFlow;
varying float vRun;
${CANYON_AERIAL_HAZE_PARS}
${CANYON_MACRO_PROBE_PARS}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  float across = vFlow.x;
  float along = vFlow.y;
  float stream = vFlow.z;
  vec2 lit = sampleCanyonMacroLight(vCanyonWorldPos);
  // Falls fray at the sides; the stream's banks are drawn by the terrain
  float edge = stream > 0.5 && uMud < 0.5 ? 1.0 : 1.0 - smoothstep(0.62, 1.0, abs(across) + (noise(vec2(along * 0.45 - uTime * 2.0, across * 2.0)) - 0.5) * 0.35);

  // Falling water: long strands racing down, swaying, and tearing apart the further they fall
  float speed = 9.0;
  across += (noise(vec2(along * 0.22 - uTime * 0.6, 4.0)) - 0.5) * 0.35 + (noise(vec2(along * 0.9 - uTime * 4.0, across * 4.0)) - 0.5) * 0.16;
  float strands = noise(vec2(across * 9.0, along * 0.20 - uTime * speed * 0.20));
  float fine = noise(vec2(across * 27.0 + 3.0, along * 0.55 - uTime * speed * 0.55));
  float clumps = noise(vec2(across * 3.0, along * 0.75 - uTime * speed * 0.75));
  float veil = smoothstep(0.34, 0.95, strands * 0.50 + fine * 0.30 + clumps * 0.35);
  float fallAlpha = edge * vFlow.w * (0.12 + 0.72 * veil);
  vec3 fallCol = mix(vec3(0.30, 0.40, 0.45), vec3(0.80, 0.86, 0.90), veil);

  // Shallow water running over the trail: see-through, with sliding foam & glitter
  vec2 p = vec2(across * 7.0, along * 1.1 - uTime * 2.6);
  float ripple = noise(p) * 0.6 + noise(p * 2.3 + 5.0) * 0.4;
  // Churned white where the fall lands, thinning to a few drifting lines
  float foamLine = 1.0 - abs(noise(p * 1.3 + vec2(0.0, 17.0)) * 2.0 - 1.0);
  float foam = smoothstep(0.86, 1.0, foamLine) * 0.14 + (1.0 - smoothstep(0.5, 4.2, along)) * smoothstep(0.30, 0.75, ripple);
  vec3 toCam = normalize(cameraPosition - vCanyonWorldPos);
  vec2 q = vec2(vCanyonWorldPos.x, vCanyonWorldPos.z) * 3.2 + uTime * vec2(0.9, 1.3);
  vec3 n = normalize(vec3((noise(q) - 0.5) * 0.34, 1.0, (noise(q + 9.0) - 0.5) * 0.34));
  float fresnel = pow(1.0 - max(0.0, dot(n, toCam)), 4.0);
  float glint = pow(max(0.0, dot(reflect(-normalize(uSunDir), n), toCam)), 240.0) * lit.x;
  vec3 streamCol = mix(vec3(0.05, 0.085, 0.085), vec3(0.42, 0.56, 0.68), fresnel);
  streamCol = mix(streamCol, vec3(0.90, 0.94, 0.95), foam);
  float streamAlpha = vFlow.w * edge * clamp(0.46 + 0.40 * fresnel + 0.5 * foam, 0.0, 0.9);

  vec3 albedo = mix(fallCol, streamCol, stream);
  vec3 outgoingLight = albedo * (0.30 * lit.y + 0.95 * lit.x * max(0.25, normalize(uSunDir).y)) + vec3(3.0) * glint * stream;
  // Floodwater: thick with silt, and only as far as it has got
  // On the trail it boils along in pale, fast-moving ridges so it can be seen in bad light
  float churn = smoothstep(0.35, 0.75, noise(vec2(across * 4.0, along * 0.9 - uTime * 7.0)) * 0.65 + noise(vec2(across * 11.0, along * 2.2 - uTime * 11.0)) * 0.35);
  vec3 mud = mix(vec3(0.24, 0.145, 0.08), vec3(0.66, 0.50, 0.36), max((0.25 + 0.75 * churn) * stream, veil * (1.0 - stream)));
  outgoingLight = mix(outgoingLight, mud * (0.42 * lit.y + 0.9 * lit.x), uMud);
  float alpha = mix(fallAlpha, streamAlpha, stream);
  float muddyAlpha = mix(min(1.0, alpha * 1.7 + 0.1 * vFlow.w * edge), edge * (0.72 + 0.26 * churn), stream);
  alpha = mix(alpha, muddyAlpha, uMud);
  alpha *= 1.0 - smoothstep(uFront - 2.5, uFront, vRun + (noise(vec2(across * 5.0, 2.0)) - 0.5) * 4.0);
  if (alpha < 0.01) discard;
  ${CANYON_AERIAL_HAZE_FRAG}
  gl_FragColor = vec4(outgoingLight, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const MIST_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelsPerUnit;
attribute vec4 aPuff; // drift direction xz, phase, size (m)
varying float vAlpha;
varying vec3 vPos;
varying float vPhase;
void main() {
  float life = fract(uTime * 0.20 + aPuff.z);
  vec3 p = position + vec3(aPuff.x, 0.0, aPuff.y) * (life * 5.6);
  p.y += life * 3.4 + sin(life * 6.2831 + aPuff.z * 9.0) * 0.35;
  vAlpha = sin(life * 3.14159) * 0.14;
  vPos = p;
  vPhase = aPuff.z;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  // Softly fade mist right as it passes near the camera lens so it never pops into a flat quad
  float nearFade = smoothstep(0.8, 3.2, -mv.z);
  vAlpha *= nearFade;
  gl_PointSize = min(300.0, aPuff.w * (0.65 + life * 1.15) * uPixelsPerUnit / max(0.5, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;

const MIST_FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vPos;
varying float vPhase;
uniform float uMud;
uniform float uTime;
uniform vec3 uSunDir;
${CANYON_MACRO_PROBE_PARS}

float mHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float mNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mHash(i), mHash(i + vec2(1.0, 0.0)), f.x), mix(mHash(i + vec2(0.0, 1.0)), mHash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r = length(uv);
  if (r > 1.0) discard;
  // Rotating billowy turbulent cloudlet instead of a flat radial disc
  float ang = vPhase * 6.2831 + uTime * 0.18;
  mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
  vec2 nUv = rot * uv * 2.4 + vec2(vPhase * 7.3, -uTime * 0.22);
  float billow = mNoise(nUv) * 0.65 + mNoise(nUv * 2.3 + 4.1) * 0.35;
  float edge = smoothstep(1.0, 0.15, r + (billow - 0.5) * 0.38);
  float a = vAlpha * edge * (0.65 + 0.55 * billow);
  if (a < 0.004) discard;

  vec2 lit = sampleCanyonMacroLight(vPos);
  vec3 viewDir = normalize(vPos - cameraPosition);
  vec3 sunDir = normalize(uSunDir);
  // Forward silver-lining mist scatter + physical 42-deg antisolar sunlit rainbow prism optics!
  float forward = pow(max(0.0, dot(viewDir, sunDir)), 3.0);
  vec3 spray = mix(vec3(0.84, 0.90, 0.94), vec3(0.42, 0.31, 0.22), uMud);
  vec3 col = spray * (0.45 * lit.y + (0.78 + 0.45 * forward) * lit.x);

  if (uMud < 0.3 && lit.x > 0.25) {
    float antiSun = dot(viewDir, -sunDir);
    // Primary rainbow peak sits around cos(42 deg) = 0.743 (span ~0.71..0.775)
    float bowT = (antiSun - 0.705) / 0.072;
    float bowEnv = smoothstep(0.0, 0.18, bowT) * (1.0 - smoothstep(0.82, 1.0, bowT));
    if (bowEnv > 0.01) {
      vec3 spectrum = clamp(vec3(
        smoothstep(0.45, 0.85, bowT),
        sin(bowT * 3.14159),
        1.0 - smoothstep(0.15, 0.55, bowT)
      ), 0.0, 1.0);
      col += spectrum * (bowEnv * lit.x * (1.0 - uMud) * 0.46);
    }
  }

  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface WaterMaterials {
  water: THREE.ShaderMaterial;
  mist: THREE.ShaderMaterial;
}

/** `flood` makes it muddy and starts it dry: raise uFront (m) to let the water run. */
export function createWaterMaterials(uniforms: CanyonShaderUniforms, flood = false): WaterMaterials {
  const shared = {
    uTime: uniforms.uTime,
    uSunDir: uniforms.uSunDir,
    uHazeCoolColor: uniforms.uHazeCoolColor,
    uHazeWarmColor: uniforms.uHazeWarmColor,
    uHazeDensity: uniforms.uHazeDensity,
    uMacroLightTex: uniforms.uMacroLightTex ?? { value: null },
    uMacroLightBounds: uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) },
  };
  return {
    water: new THREE.ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: { ...shared, uFront: { value: flood ? 0 : 1e6 }, uMud: { value: flood ? 1 : 0 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    mist: new THREE.ShaderMaterial({
      vertexShader: MIST_VERT,
      fragmentShader: MIST_FRAG,
      uniforms: { ...shared, uPixelsPerUnit: { value: 800 }, uMud: { value: flood ? 1 : 0 } },
      transparent: true,
      depthWrite: false,
    }),
  };
}

/**
 * A waterfall down the cliff, a shallow stream over the trail, and the spill into the gorge.
 * `cliffAt(s, y)` is how far the cliff face is from the trail centre at that height (m).
 */
export function buildWaterfall(
  path: CanyonPath,
  ford: FordDef,
  materials: WaterMaterials,
  cliffAt: (s: number, y: number) => number,
  /** Run over the trail as it lies instead of filling a level stream bed. */
  overTrail = false
): THREE.Group {
  const centre = path.samplePath(ford.s, 'main');
  const wall = centre.wallSide || -1;
  const waterY = overTrail ? centre.ledgeY + 0.14 : centre.ledgeY - FORD_DEPTH + WATER_DEPTH;
  const heightAt = (s: number) => (overTrail ? path.samplePath(s, 'main').ledgeY + 0.14 : waterY);
  const positions: number[] = [];
  const flow: number[] = [];
  const run: number[] = [];
  const indices: number[] = [];

  const strip = (rows: number, cols: number, upstreamRun: number, at: (r: number, u: number) => { s: number; d: number; y: number; flow: [number, number, number] }) => {
    const base = positions.length / 3;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const u = (c / cols) * 2 - 1;
        const v = at(r, u);
        const ps = path.samplePath(v.s, 'main');
        positions.push(ps.trailPos.x + ps.right2D.x * v.d, v.y, ps.trailPos.z + ps.right2D.z * v.d);
        flow.push(u, ...v.flow);
        run.push(upstreamRun + v.flow[0]);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = base + r * (cols + 1) + c;
        indices.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  };

  // Down the cliff. Once thrown clear of the rock, water never goes back in under an overhang.
  const fallRows = 14;
  const fallCols = 8;
  const fallHalf = ford.halfLength * 0.5;
  const reach: number[][] = [];
  for (let c = 0; c <= fallCols; c++) {
    const s = ford.s + ((c / fallCols) * 2 - 1) * fallHalf;
    let nearest = Infinity;
    reach.push([]);
    for (let r = 0; r <= fallRows; r++) {
      const y = waterY + FALL_HEIGHT * (1 - r / fallRows);
      nearest = Math.min(nearest, Math.max(centre.halfWidth - 0.6, cliffAt(s, y) - 0.4));
      reach[c].push(nearest);
    }
  }
  strip(fallRows, fallCols, 0, (r, u) => {
    const c = Math.round(((u + 1) / 2) * fallCols);
    const t = r / fallRows;
    return {
      s: ford.s + u * fallHalf * (0.55 + 0.45 * t),
      // Neighbouring strands hang together rather than each following its own bit of rock
      d: wall * ((reach[Math.max(0, c - 1)][r] + 2 * reach[c][r] + reach[Math.min(fallCols, c + 1)][r]) / 4),
      y: waterY + FALL_HEIGHT * (1 - t),
      flow: [FALL_HEIGHT * t, 0, Math.min(1, t * 5)],
    };
  });

  // Over the trail. Wider than its bed, so the terrain itself draws the shoreline.
  const upstream = ford.halfLength + (overTrail ? 0 : 5);
  const downstream = ford.halfLength + (overTrail ? 0 : FORD_BANK);
  const inner = centre.halfWidth + 1.4;
  const outer = centre.halfWidth + 0.45;
  strip(8, 10, FALL_HEIGHT, (r, u) => {
    const t = r / 8;
    // The banked side is whichever way the trail falls
    const s = ford.s + u * (u < 0 === path.climbs ? downstream : upstream);
    return {
      s,
      d: wall * (inner - (inner + outer) * t),
      y: heightAt(s),
      flow: [t * (inner + outer), 1, 1],
    };
  });

  // Off the edge & down into the gorge (stop at riverbed and fade cleanly to 0 so there's no hard cutoff!)
  const spillH = Math.min(SPILL_HEIGHT, Math.max(6, waterY - centre.riverY + 1.0));
  strip(10, 4, FALL_HEIGHT + inner + outer, (r, u) => {
    const t = r / 10;
    const drop = spillH * t * t;
    const s = ford.s + u * ford.halfLength * 0.75;
    return {
      s,
      d: -wall * (outer + 1.5 * t),
      y: heightAt(s) - drop,
      flow: [drop, 0, Math.pow(1 - t, 1.35)],
    };
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  geo.setAttribute('aRun', new THREE.Float32BufferAttribute(run, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  const water = new THREE.Mesh(geo, materials.water);
  water.renderOrder = 4;
  water.userData.nonBlocking = true;
  water.userData.skipFarCascade = true;

  const mistRng = new SeededRandom(`${path.seed}-waterfall-mist-${Math.round(ford.s)}-${overTrail ? 1 : 0}`);
  const foot = path.toWorld(ford.s, wall * reach[Math.round(fallCols / 2)][fallRows], waterY);
  const mistPos = new Float32Array(MIST_PUFFS * 3);
  const puffs = new Float32Array(MIST_PUFFS * 4);
  for (let i = 0; i < MIST_PUFFS; i++) {
    const along = (mistRng.next() * 2 - 1) * fallHalf;
    mistPos.set([foot.x + centre.tangent2D.x * along, foot.y + mistRng.next() * 0.5, foot.z + centre.tangent2D.z * along], i * 3);
    const spread = mistRng.range(-0.6, 0.6);
    puffs.set(
      [
        -centre.right2D.x * wall + centre.tangent2D.x * spread,
        -centre.right2D.z * wall + centre.tangent2D.z * spread,
        mistRng.next(),
        mistRng.range(1.6, 3.4),
      ],
      i * 4
    );
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
  mistGeo.setAttribute('aPuff', new THREE.BufferAttribute(puffs, 4));
  mistGeo.boundingSphere = new THREE.Sphere(foot.clone(), 12);
  const mist = new THREE.Points(mistGeo, materials.mist);
  mist.renderOrder = 5;
  mist.userData.nonBlocking = true;
  mist.userData.skipFarCascade = true;
  mist.onBeforeRender = (renderer, _scene, camera) => {
    const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
    materials.mist.uniforms.uPixelsPerUnit.value = camera.projectionMatrix.elements[5] * height * 0.5;
  };

  const group = new THREE.Group();
  group.add(water, mist);
  return group;
}
